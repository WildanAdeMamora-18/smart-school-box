# Firmware ESP32 — Smart Parcel Box

Sketsa Arduino: `parcelbox/parcelbox.ino`. Mengikuti kontrak `docs/mqtt-protocol.md`.
Pemetaan pin, keypad, sensor, dan logika kunci otomatis berasal dari prototipe awal; logika OTP lokal diganti dengan verifikasi PIN dari server.

## Persiapan (sekali)
1. Arduino IDE dengan paket board **esp32 (Espressif)**. Board: *ESP32 Dev Module*.
2. Library Manager: **Keypad** (Mark Stanley), **MQTT** (Joel Gaehwiler), **ArduinoJson** (versi 7).
3. Salin `parcelbox/config.example.h` menjadi `parcelbox/config.h`, lalu isi WiFi, alamat broker, dan `PIN_HMAC_SECRET`.
   - `MQTT_PREFIX` dan `BOX_ID` harus sama dengan `server/.env` (`parcelbox` dan `box1`).
   - `PIN_HMAC_SECRET` harus sama persis dengan `server/.env`.
   - Untuk broker lokal, isi `MQTT_HOST` dengan **IP laptop** (bukan `localhost`); ESP32 dan laptop satu WiFi. Izinkan port 1883 di firewall Windows bila gagal tersambung.
   - `config.h` sudah di `.gitignore`. Jangan di-commit.

## Cara pakai di keypad
| Aksi | Tombol |
|---|---|
| PIN penghuni | 6 digit, lalu `#` |
| PIN master (admin) | `*`, 8 digit, lalu `#` |
| Hapus semua / hapus satu digit | `C` / `D` |

Tombol `A`, `B` tidak dipakai. Prototipe lama memakai `A`–`D` untuk membuat OTP dan `*` untuk menghapus; keduanya diubah mengikuti kontrak.

## Perilaku
- **Verifikasi lokal**: hash `HMAC-SHA256(PIN_HMAC_SECRET, pin)` dicocokkan dengan daftar dari server. PIN penghuni sekali pakai dan dicek `expiresAt`. Daftar PIN, hash master, dan antrean event disimpan di flash (NVS), jadi tahan reboot.
- **Jam**: NTP saat WiFi tersedia; bila belum valid, `serverTime` dari pesan server dipakai. Selama jam belum valid, hanya PIN master yang diterima (event dikirim dengan `at: null`). Modul RTC DS3231 belum dipasang; menambahkannya membuat PIN penghuni tetap berlaku setelah mati listrik tanpa internet.
- **Lockout**: 5 kali PIN salah beruntun mengunci keypad 60 detik. Hitungan tidak bertahan setelah reboot.
- **Event**: `open_user`, `open_master`, `failed`, `door_closed`, `package_in`, masuk antrean flash dan dikirim ulang sampai terkirim (server membuang duplikat lewat `eventId`).
- **Status**: `online` (retained) dikirim setiap tersambung, dengan *last will* `offline`. Server menjawab dengan `sync`.
- **Keamanan fisik**: solenoid selalu terkunci saat boot dan saat error; kunci terbuka paling lama 8 detik atau 1 detik setelah pintu ditutup.
- Tanpa WiFi, kotak tetap bisa dipakai dengan PIN yang sudah tersimpan.

## Catatan teknis
- Rahasia HMAC tersimpan di flash firmware. Untuk keamanan lebih, aktifkan flash encryption (di luar lingkup demo).
- Buzzer tidak memakai `delay()`, supaya keypad dan MQTT tetap responsif.
- `package_in` dikirim bila HC-SR04 membaca jarak < 25 cm tiga kali beruntun dan pintu tidak sedang dibuka.

## Uji tanpa kotak asli
Jalankan broker dan server, lalu `npm run dev:box` di `server/` (simulator dengan kontrak yang sama).

## Uji dengan kotak asli (urutan saran)
1. Server + broker nyala; buka Serial Monitor 115200.
2. Harus muncul "MQTT tersambung", lalu server mencatat `[box box1] online`.
3. Minta PIN lewat server (`POST /api/pins/redeem`), ketik 6 digit + `#`: pintu terbuka dan event `open_user` terkirim.
4. Buka lalu tutup pintu: setelah 1 detik terkunci kembali dan `door_closed` terkirim.
5. Cabut WiFi, ketik PIN master/PIN yang sudah tersimpan: event masuk antrean dan terkirim saat tersambung lagi.

## Diagnosa dengan Serial Monitor (115200)
Semua log memakai cap waktu `[detik.milidetik]`. Perintah (ketik huruf lalu Enter; aktif bila `ENABLE_SERIAL_DIAG` bernilai 1):

| Perintah | Fungsi |
|---|---|
| `T` | Tes solenoid 1,5 detik tanpa WiFi/MQTT/keypad. Memisahkan masalah perangkat keras dari firmware. |
| `S` | Status: WiFi, MQTT, jumlah PIN, antrean event, jam, kondisi pintu, total reset saat solenoid menyala. |
| `H` | Bantuan. |

**Menemukan penyebab solenoid yang "klik lalu menutup lagi":**
1. Saat boot, log mencetak `penyebab: ...` (POWERON, BROWNOUT, WATCHDOG, dan seterusnya).
2. Sebelum solenoid menyala, firmware menulis jejak ke flash. Bila ESP32 reset saat solenoid masih menyala, boot berikutnya mencetak `!!! BOOT INI TERJADI SAAT SOLENOID MASIH MENYALA`. Itu bukti pasti bahwa catu daya jatuh atau ada lonjakan, bukan kesalahan program.
3. Selama solenoid menyala, log mencetak detak tiap 1 detik (`solenoid ON ... ms`). Celah waktu di antara baris berarti program sempat macet. Baris `Pintu terkunci kembali: <alasan> (solenoid ON selama N ms)` menunjukkan kenapa dan kapan kunci menutup (pintu ditutup, atau batas 8 detik).
4. Hasil tes `T`:
   - Selesai tanpa reset: catu daya kuat untuk solenoid sendirian. Coba lagi saat WiFi aktif (kemungkinan bebannya bertumpuk).
   - ESP32 reset: catu daya atau lonjakan. Lihat perbaikan di bawah.
   - Solenoid tidak bergerak, tidak ada reset: relay, kabel, atau solenoid.

**Perbaikan perangkat keras bila terbukti reset:** catu solenoid dari adaptor sendiri (COM/NO relay), dioda flyback (1N4007) paralel di solenoid (pita ke positif), adaptor USB 5 V / 2 A untuk ESP32 dengan kabel bagus, dan jangan mengambil daya solenoid dari pin 5V/VIN ESP32.

**Kode galat MQTT (`MQTT gagal (kode N)`):** `-3` gagal membuka sambungan TCP (jaringan atau IP broker salah), `-4` waktu habis, `-5`/`-6` sambungan terputus saat baca/tulis. Nilai `-3` berarti cek dulu: SSID WiFi, IP laptop di `MQTT_HOST`, broker menyala, firewall port 1883.

## Pengaman dan pedoman kode
- **Pemutus darurat solenoid:** timer perangkat keras (`HARD_CAP_MS`, 12 detik) mematikan solenoid walau `loop()` macet. Bila aktif, log menulis `PEMUTUS DARURAT aktif`.
- **Watchdog (`ENABLE_WATCHDOG`):** ESP32 restart bila loop macet lebih dari 30 detik; solenoid otomatis LOW saat boot. Bila kompilasi gagal di baris `esp_task_wdt`, set ke 0.
- **Peringatan putaran lambat:** log `PERINGATAN: satu putaran loop memakan N ms` bila pengiriman jaringan menahan program lebih dari 1,5 detik.
- **Aturan waktu:** selisih waktu SELALU memakai `sejak(t)` (memanggil `millis()` segar). Jangan menyimpan `millis()` di variabel lalu memakainya setelah memanggil fungsi lain (itu penyebab bug solenoid terkunci 1 ms).
- Saat solenoid menyala (`doorUnlocked`), jangan menjalankan operasi yang bisa memblokir (kirim MQTT, tulis flash besar). Event hanya disimpan dan dikirim setelah kunci menutup.
- Setiap perubahan logika pintu diuji dengan skenario: PIN benar tanpa membuka pintu (kunci menutup setelah 8 detik), buka lalu tutup (menutup 1 detik setelah tertutup), PIN salah 5 kali (lockout), WiFi/MQTT putus saat membuka.

## door_closed dan sensor paket
- `door_closed` dikirim begitu sensor magnet menunjukkan pintu dibuka lalu ditutup dan stabil 1,5 detik (`DOOR_CLOSE_SETTLE_MS`), bukan saat solenoid terkunci. Jarak ultrasonik saat itu (`distanceAfter`) dipakai server untuk menentukan kotak kosong atau masih berisi, jadi `JARAK_PAKET_CM` harus sama dengan `BOX_EMPTY_CM` di `server/.env` (bawaan 20).
- Bila PIN dipakai tetapi pintu tidak pernah dibuka, tidak ada `door_closed` dan paket tidak ditandai diambil.
- Setelah `door_closed`, status sensor paket diselaraskan dengan isi kotak agar paket yang masih di dalam tidak dilaporkan lagi sebagai `package_in`. `PACKAGE_CONFIRM_READS` = 2 mencegah satu bacaan sesaat memicu notifikasi.

## Diagnosa keypad dan buzzer (Serial Monitor 115200)
- **Otomatis saat boot:** `Cek keypad saat boot` memeriksa baris/kolom yang terbaca LOW saat idle (korslet ke GND, tombol tersangkut, kabel saling menyentuh) dan menyebut GPIO serta tombol yang dicurigai. `Cek buzzer saat boot` membaca level GPIO25 (harus HIGH saat diam).
- **`K`** = uji keypad: cek idle, lalu 25 detik untuk menekan semua 16 tombol. Tiap tombol tampil beserta baris/kolom/GPIO-nya, dan di akhir tombol yang belum terdeteksi dilaporkan. Satu baris/kolom penuh yang hilang berarti kabel itu putus atau longgar.
- **`B`** = uji buzzer: HIGH (harus senyap), LOW 300 ms (harus bunyi), dengan pembacaan balik level pin. Hasilnya membedakan modul aktif-HIGH, kabel sinyal ke 3V3/5V, korslet ke GND, dan modul mati.
- **`S`** menampilkan level GPIO buzzer, apakah sedang bunyi, dan jumlah tombol diterima serta kejadian banjir tombol.
- **Pengaman otomatis:** buzzer yang menyala lebih dari 2 detik dimatikan paksa dan dilaporkan; level pin dibaca balik tiap 2 detik saat diam (peringatan `MASALAH HARDWARE BUZZER` bila terbaca LOW); lebih dari 12 tombol/detik dianggap banjir dan diabaikan 2 detik (`BANJIR TOMBOL`).
