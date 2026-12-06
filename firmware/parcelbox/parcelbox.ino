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
#include "config.h"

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

const float JARAK_PAKET_CM = 25.0;
const unsigned long ULTRASONIC_INTERVAL = 250;
const int PACKAGE_CONFIRM_READS = 3;       // bacaan beruntun sebelum paket dianggap masuk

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

String input = "";
unsigned long lastKeyAt = 0;
int failCount = 0;
unsigned long lockoutUntil = 0;

// Buzzer non-blocking
unsigned long beepUntil = 0, beepNext = 0;
uint16_t beepOnMs = 0, beepOffMs = 0;
uint8_t beepLeft = 0;
bool beepIsOn = false;

unsigned long lastWifiTry = 0, lastMqttTry = 0, lastPurge = 0;

// ===============================
// BUZZER (tidak memakai delay)
// ===============================
void beepPattern(uint16_t onMs, uint16_t offMs, uint8_t count) {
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
    }
  } else if (beepLeft > 0 && (long)(now - beepNext) >= 0) {
    digitalWrite(BUZZER_PIN, LOW);
    beepIsOn = true;
    beepUntil = now + beepOnMs;
    beepLeft--;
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
void flushQueue() {
  if (!mqtt.connected() || evCount == 0) return;
  int sent = 0;
  while (sent < evCount) {
    if (!mqtt.publish(BASE + "/event", eventJson(evq[sent]), false, 1)) break;
    sent++;
  }
  if (sent > 0) {
    for (int i = sent; i < evCount; i++) evq[i - sent] = evq[i];
    evCount -= sent;
    saveQueue();
    Serial.printf("Event terkirim: %d, sisa antrean: %d\n", sent, evCount);
  }
}

void queueEvent(const char* type, const char* pinHash, float distBefore, float distAfter) {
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
  Serial.printf("Event: %s\n", type);
  flushQueue();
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
void unlockDoor(const char* type, const char* pinHash) {
  digitalWrite(SOLENOID_PIN, HIGH);
  doorUnlocked = true;
  doorWasOpened = (digitalRead(DOOR_PIN) != DOOR_CLOSED_LEVEL);
  waitingToLock = false;
  unlockStart = millis();
  distanceAtUnlock = jarakAtauNan();
  failCount = 0;
  beepPattern(150, 0, 1);
  Serial.println("PIN benar - KUNCI TERBUKA");
  queueEvent(type, pinHash, distanceAtUnlock, NAN);
}

void lockDoor() {
  digitalWrite(SOLENOID_PIN, LOW);
  bool cycleDone = doorWasOpened;     // pintu sempat dibuka lalu ditutup
  doorUnlocked = false;
  doorWasOpened = false;
  waitingToLock = false;
  Serial.println("Pintu terkunci kembali");
  if (cycleDone) queueEvent("door_closed", nullptr, distanceAtUnlock, jarakAtauNan());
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
    Serial.println("Terlalu banyak PIN salah: keypad dikunci sementara");
  } else {
    beepPattern(150, 150, 3);
    Serial.println("PIN salah / tidak berlaku");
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
    Serial.println("Jam belum valid: hanya PIN master yang diterima");
  }
  registerFailure();
}

void handleKey(char key) {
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
    Serial.println("PIN baru diterima");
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
    Serial.printf("Sinkronisasi: %d PIN, master %s\n", pinCount, masterHash[0] ? "ada" : "belum ada");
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
  Serial.println("MQTT tersambung, status online dikirim");
  flushQueue();
  return true;
}

// ===============================
// SETUP & LOOP
// ===============================
void setup() {
  Serial.begin(115200);

  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(DOOR_PIN, INPUT_PULLUP);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(SOLENOID_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, HIGH);     // buzzer mati
  digitalWrite(SOLENOID_PIN, LOW);    // selalu terkunci saat boot

  prefs.begin("parcelbox", false);
  loadAll();

  BASE = String(MQTT_PREFIX) + "/" + BOX_ID;
  clientId = String("parcelbox-") + BOX_ID;   // tetap, agar sesi persisten bekerja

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

  Serial.println("SISTEM SIAP. PIN penghuni: 6 digit lalu #. PIN master: * + 8 digit lalu #. C=hapus semua, D=hapus satu.");
  beepPattern(100, 0, 1);
}

void loop() {
  unsigned long now = millis();
  updateBuzzer();

  // Koneksi: WiFi dan MQTT dicoba ulang tanpa memblokir
  if (WiFi.status() != WL_CONNECTED) {
    if (now - lastWifiTry > 10000) { lastWifiTry = now; WiFi.reconnect(); }
  } else {
    mqtt.loop();
    if (!mqtt.connected() && now - lastMqttTry > 5000) {
      lastMqttTry = now;
      if (!connectMqtt()) Serial.printf("MQTT gagal (kode %d)\n", (int)mqtt.lastError());
    }
    // Coba kirim ulang antrean bila ada event yang tertinggal
    static unsigned long lastFlush = 0;
    if (mqtt.connected() && evCount > 0 && now - lastFlush > 5000) { lastFlush = now; flushQueue(); }
  }

  // Buang PIN kedaluwarsa tiap menit
  if (now - lastPurge > 60000) {
    lastPurge = now;
    if (purgeExpired()) savePins();
  }

  // Keypad
  if (input.length() > 0 && now - lastKeyAt > INPUT_IDLE_MS) { input = ""; Serial.println("\nInput kedaluwarsa"); }
  char key = keypad.getKey();
  if (key && !doorUnlocked) handleKey(key);

  // Sensor pintu dan kunci otomatis
  int doorState = digitalRead(DOOR_PIN);
  if (doorUnlocked) {
    if (doorState != DOOR_CLOSED_LEVEL) { doorWasOpened = true; waitingToLock = false; }
    if (doorWasOpened && doorState == DOOR_CLOSED_LEVEL) {
      if (!waitingToLock) { waitingToLock = true; doorClosedTime = now; }
      else if (now - doorClosedTime >= LOCK_DELAY_AFTER_CLOSE) lockDoor();
    } else if (!waitingToLock && now - unlockStart >= MAX_UNLOCK_TIME) {
      lockDoor();
    }
  }

  // Sensor paket (HC-SR04)
  static unsigned long lastUltra = 0;
  static bool paketAda = false;
  static int presentReads = 0;
  static float lastEmptyCm = NAN;
  if (now - lastUltra >= ULTRASONIC_INTERVAL) {
    lastUltra = now;
    float jarak = bacaJarakCM();
    if (jarak > 2.0 && jarak < JARAK_PAKET_CM) {
      if (!paketAda && !doorUnlocked && ++presentReads >= PACKAGE_CONFIRM_READS) {
        paketAda = true;
        presentReads = 0;
        beepPattern(200, 0, 1);
        queueEvent("package_in", nullptr, lastEmptyCm, jarak);
      }
    } else {
      presentReads = 0;
      if (jarak >= JARAK_PAKET_CM + 5.0) {
        paketAda = false;
        if (jarak < 900.0) lastEmptyCm = jarak;
      }
    }
  }

  delay(2);
}
