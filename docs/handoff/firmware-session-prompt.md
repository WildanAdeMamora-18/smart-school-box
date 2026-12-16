# Prompt sesi firmware ESP32

> Tempel isi blok di bawah sebagai pesan pertama di sesi Claude yang baru (folder proyek firmware), lalu lampirkan dokumen sesuai daftar di `README.md` folder ini.

```
Saya membangun FIRMWARE ESP32 untuk "Smart Parcel Box": kotak paket kayu di kos. Kurir memasukkan paket
lewat lubang khusus; penghuni membuka pintu pengambilan dengan PIN keypad yang diminta lewat aplikasi.
Server (Express) dan web sudah ada. Dokumen terlampir adalah KONTRAK protokol MQTT dan logika referensi.

## Perangkat keras
ESP32 DevKit + expansion board, keypad 4x4, sensor HC-SR04, modul buzzer, solenoid lock (lewat driver
MOSFET), sensor magnetik pintu.

## Tugas
Tulis firmware (Arduino framework / PlatformIO, usulkan mana yang cocok) yang mengimplementasikan
docs/mqtt-protocol.md:
- Verifikasi PIN LOKAL di ESP32 (daftar hash PIN dari server; HMAC-SHA256 dengan PIN_HMAC_SECRET).
  PIN penghuni sekali pakai, PIN master (diawali "*") tetap berlaku sampai diganti.
- Sinkronisasi lewat MQTT (pin/add, pin/revoke, master/set, sync) + status online dengan Last Will.
- Antrean event offline yang tahan mati listrik (flash), dikirim ulang dengan eventId unik.
- Jam: NTP saat online; jika jam belum valid setelah reboot, tolak semua PIN penghuni, hanya PIN master.
- Durasi PIN diatur admin hingga 24 jam (ttlSec 300-86400, jangan diasumsikan 30 menit): simpan daftar PIN
  di flash agar tahan reboot, pertimbangkan modul RTC DS3231, validasi expiresAt secara lokal.
- Lockout setelah beberapa kali PIN salah, buzzer, kunci solenoid dengan timeout aman.
- Event sensor: package_in (HC-SR04), door_closed (sensor magnetik), jarak sebelum/sesudah dibuka.
- Referensi perilaku: server/dev/fake-box.js (simulator yang sudah teruji terhadap server).

## Aturan keras
- Ikuti kontrak. JANGAN mengubah format topik/pesan; jika perlu perubahan, berhenti dan tanyakan.
- Rahasia (HMAC secret, kredensial WiFi/MQTT) tidak boleh di-commit; pakai file konfigurasi terpisah
  yang di-gitignore plus contoh (.example).
- Prioritaskan keamanan fisik: pintu tidak boleh terbuka saat error/reboot; kegagalan = tetap terkunci.
- Jangan menjalankan build/upload berulang; beri tahu perintah yang harus saya jalankan.
- Diskusikan rencana dulu sebelum menulis kode. Commit hanya saat diminta, tanpa Co-Authored-By/Claude.
- Jawab dan beri komentar dalam bahasa Indonesia.
```
