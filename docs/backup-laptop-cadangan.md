# Backup di Laptop Teman (Laptop Cadangan)

Tujuan: jika laptop utama rusak/hilang, laptop teman bisa menjalankan server + web + broker MQTT dengan cepat, sehingga demo tetap jalan.

## 1. Gambaran: apa yang disimpan di mana

| Komponen | Lokasi data | Perlu dibackup? |
|---|---|---|
| Kode (server, web, firmware, docs) | GitHub (`WildanAdeMamora-18/smart-school-box`) | Sudah aman jika semua branch di-push |
| Data (users, paket, PIN, rooms, aktivitas) | **Firebase Firestore** (cloud) | Tidak ikut laptop. Aman selama akun Firebase bisa diakses |
| Foto paket | **Cloudinary** (cloud) | Tidak ikut laptop |
| Rahasia (`server/.env`, `serviceAccountKey.json`, `.env` root, `firmware/parcelbox/config.h`) | **Hanya di laptop Anda** (di-gitignore) | **YA, ini yang paling kritis** |
| Broker MQTT | Lokal (Docker/aedes di laptop) | Tidak ada data, cukup dijalankan ulang |
| Akun/konsol (Firebase, Cloudinary, GitHub) | Cloud | Pastikan ada akses pemulihan (lihat bagian 6) |

Kesimpulan: karena data di cloud, backup laptop = **kode + file rahasia + alat terpasang**. Tidak perlu menyalin database.

## 2. Yang dibutuhkan di laptop teman

Software:
- Git
- Node.js LTS (v20 atau lebih baru), cek dengan `node -v`
- Docker Desktop (opsional; tanpa Docker pakai `npm run dev:broker`)
- VS Code (opsional)
- Arduino IDE (hanya jika perlu mengunggah ulang firmware ke ESP32)

Akses:
- Akses baca ke repo GitHub (Anda tambahkan teman sebagai collaborator, atau repo dibuat bisa diakses)
- File rahasia dari bagian 3, dikirim dengan aman

## 3. File rahasia yang harus dibackup

File ini TIDAK ada di GitHub (sengaja di-gitignore). Salin ke tempat aman dan jangan kirim lewat grup chat terbuka.

| File | Isi |
|---|---|
| `server/.env` | `PIN_HMAC_SECRET`, `GOOGLE_APPLICATION_CREDENTIALS`, `CLOUDINARY_URL`, `MQTT_*`, `BOX_ID` |
| `server/serviceAccountKey.json` | Kunci service account Firebase Admin |
| `.env` (root) | Konfigurasi web `VITE_FIREBASE_*` |
| `firmware/parcelbox/config.h` | WiFi, alamat broker, `PIN_HMAC_SECRET` firmware |

Cara menyimpan yang disarankan:
1. Kumpulkan keempat file ke satu folder, kompres ke ZIP **dengan password** (7-Zip, AES-256).
2. Simpan ZIP di flashdisk dan/atau penyimpanan pribadi (Google Drive pribadi).
3. Berikan password ke teman lewat jalur terpisah dari ZIP-nya.
4. Setiap kali Anda mengubah isi file tersebut (mis. ganti rahasia), perbarui ZIP.

Catatan penting:
- `PIN_HMAC_SECRET` di server dan firmware **harus sama**. Jika hilang, PIN yang sudah ada tidak bisa diverifikasi dan firmware harus diunggah ulang dengan rahasia baru.
- Jika `serviceAccountKey.json` hilang, buat baru di Firebase Console, Project settings, Service accounts, Generate new private key (kunci lama bisa dihapus).
- Untuk `CLOUDINARY_URL`, nilainya ada di dashboard Cloudinary (API Environment variable).

## 4. Setup awal di laptop teman (sekali saja)

```bash
# 1. Ambil kode
git clone https://github.com/WildanAdeMamora-18/smart-school-box.git
cd smart-school-box
git checkout feat/pin-status-dan-hardening   # atau branch terbaru yang Anda pakai

# 2. Pasang dependensi
npm install                 # web (root)
cd server && npm install && cd ..
```

Lalu letakkan file rahasia dari ZIP ke lokasi yang sama persis:

```
smart-school-box/.env
smart-school-box/server/.env
smart-school-box/server/serviceAccountKey.json
smart-school-box/firmware/parcelbox/config.h
```

Cek `server/.env`:
- `GOOGLE_APPLICATION_CREDENTIALS=./serviceAccountKey.json` (server berjalan di mode `firebase`)
- `MQTT_URL=mqtt://localhost:1883`
- `BOX_ID=box1` dan `MQTT_PREFIX=parcelbox` (sama dengan firmware)

Verifikasi:
```bash
cd server && npm test        # tes otomatis harus lulus
```

### Menyambungkan Docker, broker, dan server

Broker adalah container Mosquitto yang membuka port 1883 di laptop. Server dan ESP32 sama-sama menyambung ke port itu:

```
ESP32 ──(WiFi, IP laptop:1883)──┐
                                ├── Mosquitto (container Docker, port 1883)
Server Node ──(localhost:1883)──┘
```

Langkah:
1. Buka **Docker Desktop**, tunggu sampai statusnya running.
2. Jalankan broker: `cd server` lalu `npm run broker:up`. Perintah ini memakai `server/dev/docker-compose.yml`. Pertama kali, image `eclipse-mosquitto:2` diunduh (butuh internet). Nama container: `parcelbox-broker`.
3. Cek broker hidup: `docker ps` menampilkan `parcelbox-broker`, atau lihat log dengan `npm run broker:logs`.
4. Jalankan server (`npm run dev`). Di `server/.env` harus ada `MQTT_URL=mqtt://localhost:1883`. Server satu laptop dengan broker, jadi `localhost` sudah benar.
5. Di `config.h` firmware, isi `MQTT_HOST` dengan IPv4 laptop (dari `ipconfig`), port 1883.

Catatan:
- Broker memakai `allow_anonymous true`, tanpa user/password MQTT. Hanya untuk jaringan lokal.
- Container tidak menyala otomatis (`restart: "no"`). Setelah laptop menyala ulang, jalankan lagi `npm run broker:up`.
- Port 1883 harus diizinkan di Windows Firewall, jika tidak ESP32 tidak bisa masuk.
- Tanpa Docker: pakai `npm run dev:broker` (broker Node/aedes, port sama).
- Server tetap jalan tanpa broker; hanya pengiriman PIN ke kotak yang dilewati.
- Penghentian broker: `npm run broker:down`.

## 5. Cara menjalankan saat darurat (laptop utama tidak bisa dipakai)

Jalankan di laptop teman, urutan:

```bash
# Terminal 1: broker MQTT
cd server
npm run broker:up            # butuh Docker Desktop menyala
# tanpa Docker: npm run dev:broker

# Terminal 2: server API (HANYA SATU instance di seluruh jaringan)
cd server
npm run dev

# Terminal 3: web kurir
npm run dev                  # http://localhost:5173
```

Penting:
- Pastikan laptop utama **tidak** menjalankan server pada saat yang sama (dua server berbagi `MQTT_CLIENT_ID` `parcelbox-server` dan saling menendang dari broker).
- Login admin memakai akun yang sama (data ada di Firebase). Jika lupa kata sandi, reset lewat Firebase Console, Authentication.

### Menghubungkan ulang ESP32 (karena IP broker berubah)
ESP32 menunjuk ke IP laptop yang menjalankan broker. Di laptop cadangan IP-nya berbeda, jadi:
1. Sambungkan laptop dan ESP32 ke jaringan yang sama (disarankan hotspot HP; WiFi kampus bisa mengisolasi klien). ESP32 hanya 2,4 GHz.
2. Cari IPv4 laptop: `ipconfig`.
3. Edit `firmware/parcelbox/config.h`, isi `MQTT_HOST` dengan IP itu (port 1883, jangan `localhost`).
4. Unggah ulang firmware dari Arduino IDE. Library: Keypad, MQTT (Joel Gaehwiler), ArduinoJson v7.
5. Izinkan port 1883 di Windows Firewall:
   ```powershell
   New-NetFirewallRule -DisplayName "MQTT 1883" -Direction Inbound -Protocol TCP -LocalPort 1883 -Action Allow
   ```
   (jalankan PowerShell sebagai Administrator)
6. Pantau Serial Monitor. Jika muncul `MQTT gagal (kode N)`, catat kodenya.

Aplikasi Flutter tidak perlu diubah selama memakai backend Firebase yang sama. Jika aplikasi memanggil API server lewat alamat IP laptop, ubah alamat itu ke IP laptop cadangan.

### Daftar cek pemulihan cepat
- [ ] `node -v` dan `docker --version` berfungsi
- [ ] Repo ter-clone, `npm install` selesai di root dan `server/`
- [ ] Keempat file rahasia sudah di tempatnya
- [ ] Broker hidup (`npm run broker:logs` tanpa error)
- [ ] Server hidup dan log menyebut mode firebase
- [ ] Web terbuka di :5173 dan login admin berhasil
- [ ] ESP32 terhubung ke broker (Serial menunjukkan MQTT tersambung)
- [ ] Uji end-to-end: kurir input paket, PIN terkirim, kotak terbuka

## 6. Menjaga backup tetap segar

1. **Push semua branch** setelah setiap sesi kerja, lalu teman menjalankan `git fetch --all && git pull`. Kode yang belum di-push tidak ada di laptop cadangan.
2. **Perbarui ZIP rahasia** setiap kali berkas rahasia berubah.
3. **Akses konsol**: tambahkan teman (atau akun kedua milik Anda) sebagai Owner/Editor di Firebase project `smart-parcel-box-c8ef0` (Project settings, Users and permissions). Aktifkan juga pemulihan akun/2FA pada akun Google pemilik Firebase dan Cloudinary, serta simpan kode cadangan 2FA di tempat aman.
4. **Uji coba berkala**: sekali sebelum demo, jalankan daftar cek pemulihan di laptop teman, jangan baru mencoba saat darurat.
5. **Ekspor data Firestore (opsional)** untuk jaga-jaga akun cloud bermasalah: butuh paket Blaze untuk ekspor resmi, jadi alternatif gratisnya skrip Node kecil yang membaca koleksi `users`, `rooms`, `packages` dan menulis ke JSON. Hanya perlu jika data nyata penting; untuk demo, data bisa dibuat ulang.

## 7. Hal yang perlu diwaspadai

- Jangan commit berkas rahasia ke GitHub. `.gitignore` sudah menutupnya; tetap jangan paksa `git add -f`.
- Jika berkas rahasia pernah bocor (mis. tertempel di chat/grup), putar ulang: buat service account key baru, reset API secret Cloudinary, ganti `PIN_HMAC_SECRET` (firmware ikut diunggah ulang).
- Laptop teman memegang akses penuh ke Firebase. Pastikan teman dipercaya dan hapus berkas rahasia dari laptopnya setelah proyek selesai.
- Satu server aktif dalam satu waktu. Jika laptop utama kembali normal, matikan server di laptop cadangan.
