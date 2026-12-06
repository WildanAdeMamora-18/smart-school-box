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
