// Firmware Smart Parcel Box (ESP32) — mengikuti kontrak docs/mqtt-protocol.md.
//
// Ringkas:
//  - PIN penghuni (6 digit, sekali pakai) dan PIN master (8 digit, diawali '*') diverifikasi LOKAL
//    memakai HMAC-SHA256. Daftar hash PIN dikirim server lewat MQTT dan disimpan di flash (NVS).
//  - Event (open_user, open_master, failed, door_closed, package_in) masuk antrean flash dan dikirim
//    ulang dengan eventId unik sampai terkirim, sehingga tahan offline dan mati listrik.
//  - Kegagalan apa pun = pintu tetap terkunci.
//
// Pustaka (Library Manager): Keypad (Mark Stanley), MQTT (Joel Gaehwiler), ArduinoJson v7.
// Salin config.example.h menjadi config.h lalu isi.

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <MQTT.h>
#include <ArduinoJson.h>
#include <Keypad.h>
#include <Preferences.h>
#include <mbedtls/md.h>
#include <sys/time.h>
#include <math.h>
#include <stdarg.h>
#include <esp_system.h>
#include <esp_timer.h>
#include "config.h"

// Perintah diagnosa lewat Serial Monitor (115200): T = tes solenoid 1,5 detik, S = status, H = bantuan.
// Hanya bisa dipakai bila kabel USB tersambung. Ubah ke 0 untuk versi akhir.
#define ENABLE_SERIAL_DIAG 1

// Watchdog: ESP32 restart sendiri bila loop macet lebih dari 30 detik (solenoid otomatis terkunci saat restart).
// Bila kompilasi gagal di baris esp_task_wdt, ubah ke 0.
#define ENABLE_WATCHDOG 1
#if ENABLE_WATCHDOG
#include <esp_task_wdt.h>
#endif

#if ENABLE_WATCHDOG
#define FEED_WDT() esp_task_wdt_reset()
#else
#define FEED_WDT() do {} while (0)
#endif

// Batas mutlak solenoid menyala. Dipotong oleh timer perangkat keras yang TIDAK bergantung pada loop(),
// jadi walau program macet, koil tidak dibiarkan menyala (panas) dan pintu tidak terbuka terus.
const unsigned long HARD_CAP_MS = 12000;

// ===============================
// PIN KOMPONEN (sama dengan prototipe awal)
// ===============================
#define TRIG_PIN     32
#define ECHO_PIN     33
#define DOOR_PIN     27
#define BUZZER_PIN   25   // modul buzzer aktif-LOW
#define SOLENOID_PIN 26   // HIGH = kunci terbuka (lewat MOSFET)

const byte ROWS = 4, COLS = 4;
char keys[ROWS][COLS] = {
  {'1', '2', '3', 'A'},
  {'4', '5', '6', 'B'},
  {'7', '8', '9', 'C'},
  {'*', '0', '#', 'D'}
};
byte rowPins[ROWS] = {13, 14, 16, 17};
byte colPins[COLS] = {18, 19, 21, 22};
Keypad keypad = Keypad(makeKeymap(keys), rowPins, colPins, ROWS, COLS);

// ===============================
// PARAMETER
// ===============================
const int  PIN_LEN = 6;                    // PIN penghuni
const int  MASTER_LEN = 8;                 // PIN master (diketik setelah '*')
const int  MAX_PINS = 16;
const int  MAX_QUEUE = 20;
const int  MAX_FAILS = 5;                  // salah beruntun sebelum lockout
const unsigned long LOCKOUT_MS = 60000;
const unsigned long INPUT_IDLE_MS = 15000; // input dibuang bila diam selama ini

const int DOOR_CLOSED_LEVEL = LOW;
const unsigned long MAX_UNLOCK_TIME = 8000;
const unsigned long LOCK_DELAY_AFTER_CLOSE = 1000;

const float JARAK_PAKET_CM = 20.0;           // sama dengan BOX_EMPTY_CM di server (kotak kosong bila jarak >= nilai ini)
const unsigned long ULTRASONIC_INTERVAL = 250;
const int PACKAGE_CONFIRM_READS = 2;       // bacaan beruntun sebelum paket dianggap masuk (1 terlalu peka: tangan/bayangan sesaat)
const unsigned long DOOR_CLOSE_SETTLE_MS = 1500;  // pintu harus tetap tertutup selama ini sebelum door_closed dikirim

// ===============================
// DATA
// ===============================
struct PinEntry {
  char hash[65];
  char userId[40];
  int64_t expiresAt;   // epoch ms
};

struct EventRec {
  char id[25];
  char type[16];
  int64_t at;          // epoch ms, 0 = jam belum valid (dikirim sebagai null)
  char pinHash[65];    // kosong bila tidak ada
  float distBefore;    // NAN bila tidak ada
  float distAfter;
};

PinEntry pins[MAX_PINS];
int pinCount = 0;
char masterHash[65] = "";
EventRec evq[MAX_QUEUE];
int evCount = 0;

Preferences prefs;
WiFiClient netPlain;
WiFiClientSecure netTls;
MQTTClient mqtt(6144);
String BASE;           // <prefix>/<boxId>
String clientId;

// Keadaan pintu dan input
bool doorUnlocked = false, doorWasOpened = false, waitingToLock = false;
unsigned long unlockStart = 0, doorClosedTime = 0;
float distanceAtUnlock = NAN;

// Pemantau siklus pintu: dimulai saat PIN benar, berakhir saat door_closed terkirim. Sengaja TERPISAH dari
// penguncian: door_closed dikirim begitu sensor magnet menunjukkan pintu tertutup dan stabil, bukan saat
// solenoid terkunci (yang bisa terjadi karena batas waktu ketika pintu masih terbuka).
bool closeWatch = false, openSeen = false, closeSettling = false;
unsigned long closeSettleAt = 0;

// Status sensor paket (HC-SR04), global agar bisa diselaraskan setelah pintu ditutup.
bool paketAda = false;
int presentReads = 0;

String input = "";
unsigned long lastKeyAt = 0;
int failCount = 0;
unsigned long lockoutUntil = 0;

// Buzzer non-blocking
unsigned long beepUntil = 0, beepNext = 0;
uint16_t beepOnMs = 0, beepOffMs = 0;
uint8_t beepLeft = 0;
bool beepIsOn = false;
unsigned long buzzerOnSince = 0, beepWindowStart = 0, lastBuzzerCheck = 0, lastBuzzerWarn = 0;
uint16_t beepCallCount = 0;

// Penjaga keypad: banjir tombol (>12 tombol/detik) = tombol tersangkut, kabel kendur, atau pin mengambang.
unsigned long keyWindowStart = 0, keyIgnoreUntil = 0, lastFloodWarn = 0;
uint16_t keyWindowCount = 0;
unsigned long keyTotal = 0, floodTotal = 0;

unsigned long lastWifiTry = 0, lastMqttTry = 0, lastPurge = 0;

// ===============================
// WAKTU: selisih selalu dihitung dari millis() yang segar. JANGAN menyimpan millis() di variabel
// "now" lalu dipakai lintas pemanggilan fungsi: unlockDoor() mencatat waktu yang lebih baru daripada
// "now" di awal loop, sehingga selisih unsigned meluap (bug solenoid terkunci 1 ms).
// ===============================
static inline unsigned long sejak(unsigned long t) { return millis() - t; }

// ===============================
// LOG BERCAP WAKTU: [detik.milidetik] pesan  (bukan "logf": bentrok dengan fungsi matematika C)
// ===============================
void logt(const char* fmt, ...) {
  char buf[220];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(buf, sizeof(buf), fmt, ap);
  va_end(ap);
  unsigned long ms = millis();
  Serial.printf("[%lu.%03lu] %s\n", ms / 1000, ms % 1000, buf);
}

const char* resetReasonText(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON:   return "POWERON (daya baru menyala / listrik sempat putus)";
    case ESP_RST_SW:        return "SOFTWARE (restart dari program)";
    case ESP_RST_PANIC:     return "PANIC (program crash)";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:       return "WATCHDOG (program macet terlalu lama)";
    case ESP_RST_BROWNOUT:  return "BROWNOUT (tegangan jatuh: catu daya kurang kuat / ada lonjakan)";
    case ESP_RST_DEEPSLEEP: return "DEEPSLEEP";
    case ESP_RST_EXT:       return "TOMBOL EN/RESET ditekan";
    default:                return "LAIN-LAIN";
  }
}

// ===============================
// BUZZER (tidak memakai delay)
// ===============================
void beepPattern(uint16_t onMs, uint16_t offMs, uint8_t count) {
  // Deteksi pemanggil berlebihan: biasanya input keypad yang membanjir (tombol tersangkut / kabel kendur).
  if (sejak(beepWindowStart) > 2000) { beepWindowStart = millis(); beepCallCount = 0; }
  if (++beepCallCount == 12) {
    logt("PERINGATAN BUZZER: dipanggil 12 kali dalam 2 detik (tiap tombol/peristiwa membunyikannya). "
         "Periksa keypad: tombol tersangkut atau kabel menyentuh (ketik K di Serial Monitor).");
  }
  beepOnMs = onMs; beepOffMs = offMs; beepLeft = count;
  beepIsOn = false; beepNext = 0;
}

void updateBuzzer() {
  unsigned long now = millis();
  if (beepIsOn) {
    if ((long)(now - beepUntil) >= 0) {
      digitalWrite(BUZZER_PIN, HIGH);
      beepIsOn = false;
      beepNext = now + beepOffMs;
    } else if ((long)(now - buzzerOnSince) > 2000) {   // pengaman: tidak ada pola bunyi yang selama ini
      digitalWrite(BUZZER_PIN, HIGH);
      beepIsOn = false; beepLeft = 0;
      logt("BUZZER dimatikan paksa: menyala lebih dari 2 detik (pola tidak wajar).");
    }
  } else if (beepLeft > 0 && (long)(now - beepNext) >= 0) {
    digitalWrite(BUZZER_PIN, LOW);
    beepIsOn = true;
    buzzerOnSince = now;
    beepUntil = now + beepOnMs;
    beepLeft--;
  } else if (beepLeft == 0 && (long)(now - lastBuzzerCheck) >= 2000) {
    // Buzzer seharusnya mati. Tegaskan HIGH lalu baca balik levelnya (pin OUTPUT bisa dibaca di ESP32).
    lastBuzzerCheck = now;
    digitalWrite(BUZZER_PIN, HIGH);
    if (digitalRead(BUZZER_PIN) == LOW && (long)(now - lastBuzzerWarn) >= 5000) {
      lastBuzzerWarn = now;
      logt("MASALAH HARDWARE BUZZER: GPIO%d diperintah HIGH (mati) tetapi terbaca LOW. Pin tertarik ke GND: "
           "korsleting, kabel salah, atau modul menahan pin. Cabut kabel sinyal buzzer lalu ketik B.", BUZZER_PIN);
    }
  }
}

// ===============================
// JAM
// ===============================
bool clockValid() { return time(nullptr) > 1700000000; }

int64_t nowMs() {
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  return (int64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
}

// serverTime hanya dipakai bila jam belum valid (NTP belum tersedia).
void setClockFromServer(double serverMs) {
  if (clockValid() || serverMs < 1700000000000.0) return;
  struct timeval tv;
  tv.tv_sec = (time_t)(serverMs / 1000.0);
  tv.tv_usec = 0;
  settimeofday(&tv, nullptr);
  Serial.println("Jam diatur dari serverTime");
}

// ===============================
// HASH PIN: HMAC-SHA256(PIN_HMAC_SECRET, pin) -> hex huruf kecil (64 karakter)
// ===============================
void hashPin(const String& pin, char out[65]) {
  uint8_t mac[32];
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  mbedtls_md_hmac(info,
                  (const uint8_t*)PIN_HMAC_SECRET, strlen(PIN_HMAC_SECRET),
                  (const uint8_t*)pin.c_str(), pin.length(), mac);
  for (int i = 0; i < 32; i++) sprintf(out + i * 2, "%02x", mac[i]);
  out[64] = 0;
}

// ===============================
// PENYIMPANAN FLASH (NVS)
// ===============================
void savePins() {
  prefs.putUChar("npins", pinCount);
  if (pinCount > 0) prefs.putBytes("pins", pins, sizeof(PinEntry) * pinCount);
  else prefs.remove("pins");
}

void saveMaster() { prefs.putString("master", masterHash); }

void saveQueue() {
  prefs.putUChar("nev", evCount);
  if (evCount > 0) prefs.putBytes("evq", evq, sizeof(EventRec) * evCount);
  else prefs.remove("evq");
}

void loadAll() {
  int n = prefs.getUChar("npins", 0);
  if (n > 0 && n <= MAX_PINS &&
      prefs.getBytes("pins", pins, sizeof(PinEntry) * n) == sizeof(PinEntry) * n) pinCount = n;
  prefs.getString("master", masterHash, sizeof(masterHash));

  int e = prefs.getUChar("nev", 0);
  if (e > 0 && e <= MAX_QUEUE &&
      prefs.getBytes("evq", evq, sizeof(EventRec) * e) == sizeof(EventRec) * e) evCount = e;
  Serial.printf("Dimuat dari flash: %d PIN, master %s, %d event antre\n",
                pinCount, masterHash[0] ? "ada" : "belum ada", evCount);
}

// ===============================
// DAFTAR PIN
// ===============================
void removePinAt(int i) {
  for (int j = i; j < pinCount - 1; j++) pins[j] = pins[j + 1];
  pinCount--;
}

int findPin(const char* hash) {
  for (int i = 0; i < pinCount; i++) if (strcmp(pins[i].hash, hash) == 0) return i;
  return -1;
}

bool purgeExpired() {
  if (!clockValid()) return false;   // tanpa jam valid tidak ada yang dibuang
  bool changed = false;
  int64_t t = nowMs();
  for (int i = pinCount - 1; i >= 0; i--) {
    if (pins[i].expiresAt <= t) { removePinAt(i); changed = true; }
  }
  return changed;
}

void addPin(const char* hash, const char* userId, int64_t expiresAt) {
  int i = findPin(hash);
  if (i < 0) {
    if (pinCount >= MAX_PINS) { purgeExpired(); }
    if (pinCount >= MAX_PINS) removePinAt(0);   // buang yang terlama
    i = pinCount++;
  }
  strlcpy(pins[i].hash, hash, sizeof(pins[i].hash));
  strlcpy(pins[i].userId, userId, sizeof(pins[i].userId));
  pins[i].expiresAt = expiresAt;
}

// ===============================
// ANTREAN EVENT
// ===============================
void newEventId(char out[25]) {
  snprintf(out, 25, "%08x%08x", (unsigned)esp_random(), (unsigned)esp_random());
}

String eventJson(const EventRec& e) {
  String s = "{\"eventId\":\"";
  s += e.id; s += "\",\"type\":\""; s += e.type; s += "\",\"at\":";
  if (e.at > 0) { char b[24]; snprintf(b, sizeof(b), "%lld", (long long)e.at); s += b; }
  else s += "null";
  if (e.pinHash[0]) { s += ",\"pinHash\":\""; s += e.pinHash; s += "\""; }
  if (!isnan(e.distBefore)) { s += ",\"distanceBefore\":"; s += String(e.distBefore, 1); }
  if (!isnan(e.distAfter))  { s += ",\"distanceAfter\":";  s += String(e.distAfter, 1); }
  s += "}";
  return s;
}

// Kirim semua event antre berurutan; berhenti di kegagalan pertama dan coba lagi nanti.
// maxEvents membatasi lama blokir (tiap publish QoS 1 menunggu balasan broker).
void flushQueue(int maxEvents = 3) {
  if (!mqtt.connected() || evCount == 0) return;
  int sent = 0;
  while (sent < evCount && sent < maxEvents) {
    if (!mqtt.publish(BASE + "/event", eventJson(evq[sent]), false, 1)) break;
    sent++;
  }
  if (sent > 0) {
    for (int i = sent; i < evCount; i++) evq[i - sent] = evq[i];
    evCount -= sent;
    saveQueue();
    logt("Event terkirim: %d, sisa antrean: %d", sent, evCount);
  }
}

// flushNow=false: hanya simpan; dikirim nanti oleh loop (dipakai saat pintu dibuka agar tidak memblokir).
void queueEvent(const char* type, const char* pinHash, float distBefore, float distAfter, bool flushNow = true) {
  if (evCount >= MAX_QUEUE) {                       // antrean penuh: buang yang terlama
    for (int i = 1; i < evCount; i++) evq[i - 1] = evq[i];
    evCount--;
  }
  EventRec& e = evq[evCount++];
  memset(&e, 0, sizeof(e));
  newEventId(e.id);
  strlcpy(e.type, type, sizeof(e.type));
  e.at = clockValid() ? nowMs() : 0;
  if (pinHash) strlcpy(e.pinHash, pinHash, sizeof(e.pinHash));
  e.distBefore = distBefore;
  e.distAfter = distAfter;
  saveQueue();
  logt("Event: %s (antre: %d)", type, evCount);
  if (flushNow) flushQueue();
}

// ===============================
// SENSOR
// ===============================
float bacaJarakCM() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);
  long duration = pulseIn(ECHO_PIN, HIGH, 25000);
  if (duration == 0) return 999.0;
  return duration * 0.0343 / 2.0;
}

float jarakAtauNan() {
  float d = bacaJarakCM();
  return d >= 900.0 ? NAN : d;
}

// ===============================
// PINTU
// ===============================
// Pemutus darurat: callback timer perangkat keras mematikan solenoid walau loop() sedang macet.
volatile bool hardCutFired = false;
esp_timer_handle_t hardCutTimer = nullptr;

static void hardCutCallback(void*) {
  digitalWrite(SOLENOID_PIN, LOW);
  hardCutFired = true;
}

static void armHardCut() {
  if (!hardCutTimer) return;
  esp_timer_stop(hardCutTimer);                                    // galat bila belum jalan: diabaikan
  esp_timer_start_once(hardCutTimer, (uint64_t)HARD_CAP_MS * 1000ULL);
}

static void disarmHardCut() {
  if (hardCutTimer) esp_timer_stop(hardCutTimer);
}

// Jejak "sedang membuka" disimpan di flash SEBELUM solenoid menyala. Bila ESP32 mati/reset saat
// solenoid menyala, boot berikutnya melaporkannya (lihat setup) sehingga penyebabnya jelas.
void unlockDoor(const char* type, const char* pinHash) {
  distanceAtUnlock = jarakAtauNan();               // ukur sebelum solenoid menyala (noise)
  doorWasOpened = (digitalRead(DOOR_PIN) != DOOR_CLOSED_LEVEL);
  closeWatch = true;
  openSeen = doorWasOpened;
  closeSettling = false;
  queueEvent(type, pinHash, distanceAtUnlock, NAN, false);   // simpan saja; dikirim setelah kunci
  prefs.putUChar("unl", 1);

  digitalWrite(SOLENOID_PIN, HIGH);
  doorUnlocked = true;
  waitingToLock = false;
  failCount = 0;
  unlockStart = millis();                          // jendela buka dihitung dari sini
  armHardCut();
  beepPattern(150, 0, 1);
  logt("PIN benar - KUNCI TERBUKA (solenoid ON, pintu %s)", doorWasOpened ? "terbuka" : "tertutup");
}

void lockDoor(const char* reason) {
  digitalWrite(SOLENOID_PIN, LOW);
  disarmHardCut();
  prefs.putUChar("unl", 0);
  unsigned long onMs = millis() - unlockStart;
  doorUnlocked = false;
  doorWasOpened = false;
  waitingToLock = false;
  logt("Pintu terkunci kembali: %s (solenoid ON selama %lu ms)", reason, onMs);
  // Pintu tidak pernah dibuka: tidak ada door_closed. Bila sudah dibuka tapi belum tertutup, pemantau
  // (closeWatch) tetap berjalan dan mengirim door_closed saat pintu benar-benar tertutup.
  if (!openSeen) closeWatch = false;
}

// ===============================
// VERIFIKASI PIN (lokal)
// ===============================
void registerFailure() {
  queueEvent("failed", nullptr, NAN, NAN);
  failCount++;
  if (failCount >= MAX_FAILS) {
    failCount = 0;
    lockoutUntil = millis() + LOCKOUT_MS;
    beepPattern(600, 150, 2);
    logt("Terlalu banyak PIN salah: keypad dikunci %lu detik", LOCKOUT_MS / 1000);
  } else {
    beepPattern(150, 150, 3);
    logt("PIN salah / tidak berlaku (salah beruntun: %d/%d)", failCount, MAX_FAILS);
  }
}

void submitInput() {
  if (input.length() == 0) return;
  char h[65];

  if (input[0] == '*') {                              // PIN master
    String pin = input.substring(1);
    if (pin.length() == MASTER_LEN && masterHash[0]) {
      hashPin(pin, h);
      if (strcmp(h, masterHash) == 0) { unlockDoor("open_master", nullptr); return; }
    }
    registerFailure();
    return;
  }

  if (input.length() == PIN_LEN && clockValid()) {    // PIN penghuni (butuh jam valid)
    hashPin(input, h);
    int i = findPin(h);
    if (i >= 0 && pins[i].expiresAt > nowMs()) {
      removePinAt(i);                                 // sekali pakai
      savePins();
      unlockDoor("open_user", h);
      return;
    }
  } else if (!clockValid()) {
    logt("Jam belum valid: hanya PIN master yang diterima");
  }
  registerFailure();
}

void handleKey(char key) {
  keyTotal++;
  // Penjaga banjir tombol: lebih dari 12 tombol dalam 1 detik tidak mungkin ditekan manusia.
  if (sejak(keyWindowStart) > 1000) { keyWindowStart = millis(); keyWindowCount = 0; }
  if (++keyWindowCount > 12) {
    floodTotal++;
    keyIgnoreUntil = millis() + 2000;
    if (sejak(lastFloodWarn) > 5000) {
      lastFloodWarn = millis();
      logt("BANJIR TOMBOL: >12 tombol/detik (tombol terakhir '%c'). Kemungkinan tombol tersangkut, kabel keypad kendur/menyentuh, "
           "atau pin mengambang. Input diabaikan 2 detik. Ketik K untuk uji keypad.", key);
    }
    return;
  }
  if (millis() < keyIgnoreUntil) return;
  if (key < '0' || key > '9') logt("Tombol '%c'", key);
  lastKeyAt = millis();
  if (millis() < lockoutUntil) { beepPattern(60, 0, 1); return; }

  if (key >= '0' && key <= '9') {
    int maxLen = (input.length() > 0 && input[0] == '*') ? 1 + MASTER_LEN : PIN_LEN;
    if ((int)input.length() < maxLen) { input += key; Serial.print("*"); beepPattern(15, 0, 1); }
  } else if (key == '*') {
    if (input.length() == 0) { input = "*"; Serial.print("[master]"); beepPattern(15, 0, 1); }
  } else if (key == '#') {
    Serial.println();
    submitInput();
    input = "";
  } else if (key == 'C') {                            // hapus semua
    input = "";
    Serial.println("\nInput dihapus");
  } else if (key == 'D') {                            // hapus satu digit
    if (input.length() > 0) input.remove(input.length() - 1);
  }
}

// ===============================
// MQTT
// ===============================
void onMessage(String& topic, String& payload) {
  String kind = topic.substring(BASE.length() + 1);
  JsonDocument doc;
  if (deserializeJson(doc, payload)) { Serial.println("Pesan MQTT bukan JSON, diabaikan"); return; }

  setClockFromServer(doc["serverTime"] | 0.0);

  if (kind == "pin/add") {
    const char* h = doc["hash"] | "";
    if (strlen(h) != 64) return;
    addPin(h, doc["userId"] | "", (int64_t)(doc["expiresAt"] | 0.0));
    savePins();
    logt("PIN baru diterima dari server (total %d)", pinCount);
  } else if (kind == "pin/revoke") {
    int i = findPin(doc["hash"] | "");
    if (i >= 0) { removePinAt(i); savePins(); Serial.println("PIN dicabut"); }
  } else if (kind == "master/set") {
    const char* h = doc["hash"] | "";
    if (strlen(h) == 64) { strlcpy(masterHash, h, sizeof(masterHash)); saveMaster(); Serial.println("PIN master diperbarui"); }
  } else if (kind == "sync") {
    pinCount = 0;                                      // ganti seluruh daftar
    for (JsonObject p : doc["pins"].as<JsonArray>()) {
      const char* h = p["hash"] | "";
      if (strlen(h) == 64) addPin(h, p["userId"] | "", (int64_t)(p["expiresAt"] | 0.0));
    }
    const char* mh = doc["masterHash"] | "";
    strlcpy(masterHash, strlen(mh) == 64 ? mh : "", sizeof(masterHash));
    savePins();
    saveMaster();
    logt("Sinkronisasi: %d PIN, master %s", pinCount, masterHash[0] ? "ada" : "belum ada");
  }
}

bool connectMqtt() {
  mqtt.setWill((BASE + "/status").c_str(), "offline", true, 1);
  bool ok = strlen(MQTT_USER) > 0 ? mqtt.connect(clientId.c_str(), MQTT_USER, MQTT_PASS)
                                  : mqtt.connect(clientId.c_str());
  if (!ok) return false;
  mqtt.subscribe(BASE + "/pin/add", 1);
  mqtt.subscribe(BASE + "/pin/revoke", 1);
  mqtt.subscribe(BASE + "/master/set", 1);
  mqtt.subscribe(BASE + "/sync", 1);
  mqtt.publish(BASE + "/status", "online", true, 1);   // memicu sync dari server
  logt("MQTT tersambung, status online dikirim");
  flushQueue();
  return true;
}

// ===============================
// DIAGNOSA (Serial Monitor)
// ===============================
#if ENABLE_SERIAL_DIAG
// Menyalakan solenoid 1,5 detik tanpa WiFi/MQTT/keypad: memisahkan masalah perangkat keras dari firmware.
// Jejak "unl" disimpan dulu, jadi kalau ESP32 reset saat tes, boot berikutnya melaporkannya.
void testSolenoid() {
  if (doorUnlocked) { logt("Tes dibatalkan: pintu sedang dalam jendela buka"); return; }
  logt("TES SOLENOID: ON 1500 ms. Jika ESP32 reset di sini = catu daya/lonjakan.");
  prefs.putUChar("unl", 1);
  digitalWrite(SOLENOID_PIN, HIGH);
  unsigned long t0 = millis();
  while (millis() - t0 < 1500) { logt("  ... solenoid ON %lu ms", millis() - t0); delay(250); }
  digitalWrite(SOLENOID_PIN, LOW);
  prefs.putUChar("unl", 0);
  logt("TES SOLENOID selesai TANPA reset (catu daya cukup untuk solenoid + ESP32)");
}

void printStatus() {
  logt("== STATUS == uptime %lu detik, heap bebas %u byte", millis() / 1000, (unsigned)ESP.getFreeHeap());
  logt("WiFi: %s | SSID %s | IP %s | RSSI %d dBm", WiFi.status() == WL_CONNECTED ? "tersambung" : "TERPUTUS",
       WiFi.SSID().c_str(), WiFi.localIP().toString().c_str(), WiFi.RSSI());
  logt("MQTT: %s -> %s:%d | antrean event %d", mqtt.connected() ? "tersambung" : "TERPUTUS", MQTT_HOST, MQTT_PORT, evCount);
  logt("PIN tersimpan %d | master %s | jam valid %s", pinCount, masterHash[0] ? "ada" : "belum ada", clockValid() ? "ya" : "belum");
  logt("Pintu %s | kunci %s | total reset saat solenoid ON: %u", digitalRead(DOOR_PIN) == DOOR_CLOSED_LEVEL ? "tertutup" : "terbuka",
       doorUnlocked ? "TERBUKA" : "terkunci", (unsigned)prefs.getUChar("unlrst", 0));
  logt("Buzzer: GPIO%d terbaca %s (normal HIGH saat diam), pola %s | Keypad: %lu tombol diterima, %lu kali banjir",
       BUZZER_PIN, digitalRead(BUZZER_PIN) ? "HIGH" : "LOW", beepIsOn ? "SEDANG BUNYI" : "diam", keyTotal, floodTotal);
}

// Cek keypad TANPA pustaka Keypad (membaca pin langsung). Mengikuti cara pustaka memindai:
// kolom di-LOW-kan satu per satu (OUTPUT), baris dibaca dengan pull-up. Saat tidak ada tombol ditekan,
// semua baris harus HIGH. Mengembalikan jumlah temuan masalah.
static void keypadPinsIdle() {
  for (int r = 0; r < ROWS; r++) pinMode(rowPins[r], INPUT_PULLUP);
  for (int c = 0; c < COLS; c++) pinMode(colPins[c], INPUT);
}

int keypadIdleCheck() {
  int faults = 0;
  keypadPinsIdle();
  delay(5);
  for (int r = 0; r < ROWS; r++) {
    if (digitalRead(rowPins[r]) == LOW) {
      logt("KEYPAD MASALAH: baris %d (GPIO%d) terbaca LOW saat idle. Kabel korslet ke GND, tombol tersangkut, atau pin salah.", r, rowPins[r]);
      faults++;
    }
  }
  for (int c = 0; c < COLS; c++) {                      // kolom diberi pull-up sementara
    pinMode(colPins[c], INPUT_PULLUP);
    delay(2);
    if (digitalRead(colPins[c]) == LOW) {
      logt("KEYPAD MASALAH: kolom %d (GPIO%d) terbaca LOW walau diberi pull-up. Korslet ke GND atau tersambung ke pin lain.", c, colPins[c]);
      faults++;
    }
    pinMode(colPins[c], INPUT);
  }
  for (int c = 0; c < COLS; c++) {                      // tombol tersangkut / korslet antar-kabel
    pinMode(colPins[c], OUTPUT);
    digitalWrite(colPins[c], LOW);
    delayMicroseconds(200);
    for (int r = 0; r < ROWS; r++) {
      if (digitalRead(rowPins[r]) == LOW) {
        logt("KEYPAD MASALAH: baris %d (GPIO%d) tersambung ke kolom %d (GPIO%d) tanpa ditekan = tombol '%c' tersangkut atau kabel menyentuh.",
             r, rowPins[r], c, colPins[c], keys[r][c]);
        faults++;
      }
    }
    pinMode(colPins[c], INPUT);
  }
  keypadPinsIdle();
  return faults;
}

// Uji interaktif 25 detik: tekan semua 16 tombol; yang belum terdeteksi dilaporkan di akhir.
void keypadLiveTest() {
  logt("UJI KEYPAD 25 detik: tekan semua 16 tombol satu per satu. Hasil mentah langsung tampil.");
  bool seen[ROWS][COLS] = {};
  bool down[ROWS][COLS] = {};
  unsigned long t0 = millis();
  while (sejak(t0) < 25000) {
    FEED_WDT();
    keypadPinsIdle();
    for (int c = 0; c < COLS; c++) {
      pinMode(colPins[c], OUTPUT);
      digitalWrite(colPins[c], LOW);
      delayMicroseconds(200);
      for (int r = 0; r < ROWS; r++) {
        bool pressed = digitalRead(rowPins[r]) == LOW;
        if (pressed && !down[r][c]) {
          logt("  tombol '%c' terdeteksi (baris %d GPIO%d, kolom %d GPIO%d)", keys[r][c], r, rowPins[r], c, colPins[c]);
          seen[r][c] = true;
        }
        down[r][c] = pressed;
      }
      pinMode(colPins[c], INPUT);
    }
    delay(5);
  }
  keypadPinsIdle();
  int missing = 0;
  for (int r = 0; r < ROWS; r++) for (int c = 0; c < COLS; c++) if (!seen[r][c]) {
    logt("  BELUM TERDETEKSI: '%c' (baris %d GPIO%d, kolom %d GPIO%d)", keys[r][c], r, rowPins[r], c, colPins[c]);
    missing++;
  }
  if (missing == 0) logt("UJI KEYPAD: semua 16 tombol terdeteksi. Keypad dan kabelnya sehat.");
  else if (missing == ROWS * COLS) logt("UJI KEYPAD: TIDAK ADA tombol terdeteksi. Cek konektor/kabel pita keypad, urutan pin, dan GND.");
  else logt("UJI KEYPAD: %d tombol tidak terdeteksi. Jika satu baris/kolom penuh yang hilang, kabel baris/kolom itu putus atau longgar.", missing);
}

// Uji buzzer: HIGH (harus SENYAP) 1 detik, LOW (harus BUNYI) 300 ms, lalu HIGH lagi, dengan pembacaan balik level pin.
void buzzerTest() {
  logt("UJI BUZZER: ikuti petunjuk, dengarkan buzzer.");
  digitalWrite(BUZZER_PIN, HIGH);
  delay(50);
  logt("  1) GPIO%d = HIGH (diperintah MATI), terbaca %s. Buzzer harus SENYAP (1 detik).", BUZZER_PIN, digitalRead(BUZZER_PIN) ? "HIGH" : "LOW");
  delay(1000);
  logt("  2) Buzzer tetap bunyi pada langkah 1 = modul AKTIF-HIGH (ubah logika) atau kaki sinyal tersambung ke 3V3/5V atau transistor rusak.");
  digitalWrite(BUZZER_PIN, LOW);
  delay(30);
  logt("  3) GPIO%d = LOW (diperintah BUNYI 300 ms), terbaca %s. Buzzer harus BUNYI.", BUZZER_PIN, digitalRead(BUZZER_PIN) ? "HIGH" : "LOW");
  delay(300);
  digitalWrite(BUZZER_PIN, HIGH);
  delay(30);
  logt("  4) GPIO%d kembali HIGH, terbaca %s. Tidak bunyi pada langkah 3 = kabel/daya buzzer putus atau modul rusak.", BUZZER_PIN, digitalRead(BUZZER_PIN) ? "HIGH" : "LOW");
  if (digitalRead(BUZZER_PIN) == LOW) logt("  !! Pin tertahan LOW walau diperintah HIGH: korslet ke GND di jalur buzzer.");
}

void handleSerialCommand(char c) {
  if (c == 't' || c == 'T') testSolenoid();
  else if (c == 's' || c == 'S') printStatus();
  else if (c == 'k' || c == 'K') { int f = keypadIdleCheck(); logt("Cek idle keypad: %s", f ? "ADA MASALAH (lihat di atas)" : "OK"); keypadLiveTest(); }
  else if (c == 'b' || c == 'B') buzzerTest();
  else if (c == 'h' || c == 'H' || c == '?')
    logt("Perintah: T = tes solenoid | K = uji keypad (idle + 25 dtk tekan tombol) | B = uji buzzer | S = status | H = bantuan");
}
#endif

// ===============================
// SETUP & LOOP
// ===============================
void setup() {
  pinMode(SOLENOID_PIN, OUTPUT);
  digitalWrite(SOLENOID_PIN, LOW);   // terkunci sedini mungkin saat boot
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, HIGH);    // buzzer (aktif-LOW) mati sedini mungkin
  Serial.begin(115200);

  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(DOOR_PIN, INPUT_PULLUP);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(SOLENOID_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, HIGH);     // buzzer mati
  digitalWrite(SOLENOID_PIN, LOW);    // selalu terkunci saat boot

  prefs.begin("parcelbox", false);
  logt("==== BOOT ====  penyebab: %s", resetReasonText(esp_reset_reason()));
  if (prefs.getUChar("unl", 0) == 1) {
    prefs.putUChar("unl", 0);
    uint8_t n = prefs.getUChar("unlrst", 0) + 1;
    prefs.putUChar("unlrst", n);
    logt("!!! BOOT INI TERJADI SAAT SOLENOID MASIH MENYALA (kejadian ke-%u).", (unsigned)n);
    logt("!!! ESP32 mati/reset ketika solenoid menyala: hampir pasti catu daya jatuh atau ada lonjakan dari solenoid/relay.");
    logt("!!! Perbaikan: catu solenoid terpisah, dioda flyback paralel solenoid, adaptor USB 5V 2A. Lihat firmware/README.md.");
  }
  loadAll();
#if ENABLE_SERIAL_DIAG
  {
    int kf = keypadIdleCheck();
    logt("Cek keypad saat boot: %s", kf ? "ADA MASALAH (lihat pesan KEYPAD MASALAH di atas)" : "OK (tidak ada tombol tersangkut/korslet)");
    logt("Cek buzzer saat boot: GPIO%d terbaca %s (harus HIGH)", BUZZER_PIN, digitalRead(BUZZER_PIN) ? "HIGH" : "LOW");
  }
#endif

  esp_timer_create_args_t cutArgs = {};
  cutArgs.callback = hardCutCallback;
  cutArgs.name = "kunci-darurat";
  esp_timer_create(&cutArgs, &hardCutTimer);

  BASE = String(MQTT_PREFIX) + "/" + BOX_ID;
  clientId = String("parcelbox-") + BOX_ID;   // tetap, agar sesi persisten bekerja

  WiFi.onEvent([](arduino_event_id_t event, arduino_event_info_t info) {
    if (event == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) logt("WiFi terputus (kode alasan %d)", (int)info.wifi_sta_disconnected.reason);
    else if (event == ARDUINO_EVENT_WIFI_STA_GOT_IP) logt("WiFi dapat IP");
  });
  WiFi.mode(WIFI_STA);
  WiFi.setTxPower(WIFI_POWER_11dBm);          // mencegah lonjakan arus yang membuat chip hang
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  configTime(0, 0, NTP_SERVER);               // NTP berjalan otomatis begitu WiFi tersambung

  Client* net = &netPlain;
#if MQTT_USE_TLS
  netTls.setCACert(MQTT_CA_CERT);
  net = &netTls;
#endif
  mqtt.begin(MQTT_HOST, MQTT_PORT, *net);
  mqtt.setOptions(30, false, 5000);           // keepalive 30 dtk, sesi persisten, timeout 5 dtk
  mqtt.onMessage(onMessage);

  // WiFi tidak ditunggu tanpa batas: kotak tetap bisa dipakai offline (PIN dari flash).
  Serial.print("Menghubungkan WiFi");
  for (int i = 0; i < 20 && WiFi.status() != WL_CONNECTED; i++) { delay(500); Serial.print("."); }
  Serial.println(WiFi.status() == WL_CONNECTED ? "\nWiFi terhubung: " + WiFi.localIP().toString()
                                               : "\nWiFi belum tersambung, lanjut mode offline");

  logt("SISTEM SIAP. PIN penghuni: 6 digit lalu #. PIN master: * + 8 digit lalu #. C=hapus semua, D=hapus satu.");
#if ENABLE_SERIAL_DIAG
  logt("Diagnosa serial aktif: ketik T (solenoid), K (keypad), B (buzzer), S (status), H (bantuan) lalu Enter.");
#endif
  beepPattern(100, 0, 1);

#if ENABLE_WATCHDOG
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  esp_task_wdt_config_t wdtCfg = {};
  wdtCfg.timeout_ms = 30000;
  wdtCfg.idle_core_mask = 0;
  wdtCfg.trigger_panic = true;
  esp_task_wdt_reconfigure(&wdtCfg);
#else
  esp_task_wdt_init(30, true);
#endif
  esp_task_wdt_add(NULL);
#endif
}

void loop() {
#if ENABLE_WATCHDOG
  esp_task_wdt_reset();
#endif
  // Deteksi macet: putaran yang terlalu lama (biasanya pengiriman MQTT/WiFi yang menunggu).
  static unsigned long lastLoopAt = 0;
  if (lastLoopAt != 0 && sejak(lastLoopAt) > 1500) logt("PERINGATAN: satu putaran loop memakan %lu ms", sejak(lastLoopAt));
  lastLoopAt = millis();

  updateBuzzer();
#if ENABLE_SERIAL_DIAG
  while (Serial.available()) handleSerialCommand((char)Serial.read());
#endif

  // Pemutus darurat solenoid sudah memotong daya: samakan keadaan program.
  if (hardCutFired) {
    hardCutFired = false;
    if (doorUnlocked) lockDoor("PEMUTUS DARURAT aktif (solenoid melewati batas waktu mutlak)");
  }

  // Koneksi: WiFi dan MQTT dicoba ulang tanpa memblokir
  if (WiFi.status() != WL_CONNECTED) {
    if (sejak(lastWifiTry) > 10000) { lastWifiTry = millis(); WiFi.reconnect(); }
  } else {
    mqtt.loop();
    if (!mqtt.connected() && sejak(lastMqttTry) > 5000) {
      lastMqttTry = millis();
      if (!connectMqtt()) logt("MQTT gagal (kode %d) ke %s:%d", (int)mqtt.lastError(), MQTT_HOST, MQTT_PORT);
    }
    // Coba kirim ulang antrean bila ada event yang tertinggal. Tidak saat solenoid menyala:
    // pengiriman bisa menahan program beberapa detik.
    static unsigned long lastFlush = 0;
    if (mqtt.connected() && evCount > 0 && !doorUnlocked && sejak(lastFlush) > 2000) { lastFlush = millis(); flushQueue(); }
  }

  // Buang PIN kedaluwarsa tiap menit
  if (sejak(lastPurge) > 60000) {
    lastPurge = millis();
    if (purgeExpired()) savePins();
  }

  // Keypad
  if (input.length() > 0 && sejak(lastKeyAt) > INPUT_IDLE_MS) { input = ""; Serial.println("\nInput kedaluwarsa"); }
  char key = keypad.getKey();
  if (key && !doorUnlocked) handleKey(key);

  // Sensor pintu dan kunci otomatis
  int doorState = digitalRead(DOOR_PIN);
  static int prevDoor = -1;
  if (doorState != prevDoor) {
    prevDoor = doorState;
    logt("Sensor pintu: %s", doorState == DOOR_CLOSED_LEVEL ? "TERTUTUP" : "TERBUKA");
  }
  // door_closed: sensor magnet menunjukkan pintu dibuka lalu ditutup lagi dan stabil.
  if (closeWatch) {
    if (doorState != DOOR_CLOSED_LEVEL) { openSeen = true; closeSettling = false; }
    else if (openSeen) {
      if (!closeSettling) { closeSettling = true; closeSettleAt = millis(); }
      else if (sejak(closeSettleAt) >= DOOR_CLOSE_SETTLE_MS) {
        float after = jarakAtauNan();
        closeWatch = false; openSeen = false; closeSettling = false;
        queueEvent("door_closed", nullptr, distanceAtUnlock, after, !doorUnlocked);  // saat solenoid masih ON hanya disimpan
        // Selaraskan sensor paket dengan isi kotak sekarang agar paket yang masih di dalam tidak dilaporkan sebagai package_in baru.
        paketAda = (!isnan(after) && after > 2.0 && after < JARAK_PAKET_CM);
        presentReads = 0;
      }
    }
  }
  if (doorUnlocked) {
    static unsigned long lastBeat = 0;
    if (sejak(lastBeat) >= 1000) {                    // detak: celah waktu di log = program sempat macet
      lastBeat = millis();
      logt("solenoid ON %lu ms | pintu %s | heap %u", sejak(unlockStart),
           doorState == DOOR_CLOSED_LEVEL ? "tertutup" : "terbuka", (unsigned)ESP.getFreeHeap());
    }
    if (doorState != DOOR_CLOSED_LEVEL) { doorWasOpened = true; waitingToLock = false; }
    if (doorWasOpened && doorState == DOOR_CLOSED_LEVEL) {
      if (!waitingToLock) { waitingToLock = true; doorClosedTime = millis(); }
      else if (sejak(doorClosedTime) >= LOCK_DELAY_AFTER_CLOSE) lockDoor("pintu sudah ditutup");
    } else if (!waitingToLock && sejak(unlockStart) >= MAX_UNLOCK_TIME) {
      lockDoor("batas waktu buka habis");
    }
  }

  // Sensor paket (HC-SR04)
  static unsigned long lastUltra = 0;
  static float lastEmptyCm = NAN;
  if (sejak(lastUltra) >= ULTRASONIC_INTERVAL) {
    lastUltra = millis();
    float jarak = bacaJarakCM();
    if (jarak > 2.0 && jarak < JARAK_PAKET_CM) {
      if (!paketAda && !doorUnlocked && !closeWatch && ++presentReads >= PACKAGE_CONFIRM_READS) {
        paketAda = true;
        presentReads = 0;
        beepPattern(200, 0, 1);
        queueEvent("package_in", nullptr, lastEmptyCm, jarak);
      }
    } else {
      presentReads = 0;
      if (jarak >= JARAK_PAKET_CM + 5.0 && !closeWatch) {   // selama siklus pintu, diselaraskan saat door_closed
        paketAda = false;
        if (jarak < 900.0) lastEmptyCm = jarak;
      }
    }
  }

  delay(2);
}
