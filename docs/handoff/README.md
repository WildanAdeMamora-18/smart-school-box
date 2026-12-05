# Serah terima ke sesi Claude lain

Dokumen di `docs/` adalah **sumber kebenaran** kontrak antara server, aplikasi, dan firmware. Jika kontrak berubah, perbarui di repo ini dulu (sesi backend), lalu salin ulang ke sesi lain.

## Sesi Flutter (aplikasi penghuni + admin)
Prompt: `flutter-session-prompt.md`. Lampirkan:

| File | Kegunaan |
|---|---|
| `docs/flutter-guide.md` | panduan utama (alur login, PIN, paket, FCM, layar admin) |
| `docs/api.md` | endpoint server |
| `docs/firestore-schema.md` | struktur data Firestore |
| `firestore.rules` | apa yang boleh dibaca/ditulis klien |
| `firestore.indexes.json` | indeks yang dibutuhkan query |
| tangkapan layar web kurir (opsional) | acuan gaya visual (tema terang/gelap, warna aksen) |

Jangan lampirkan: `server/.env`, service account Firebase, atau kode `server/` (tidak perlu dan berisiko membocorkan rahasia).

## Sesi firmware (ESP32)
Prompt: `firmware-session-prompt.md`. Lampirkan:

| File | Kegunaan |
|---|---|
| `docs/mqtt-protocol.md` | kontrak topik dan pesan MQTT, aturan verifikasi |
| `server/dev/fake-box.js` | implementasi referensi logika kotak (teruji) |
| `server/src/services/pinService.js` | cara hash PIN dihitung (`HMAC-SHA256`) |

Rahasia `PIN_HMAC_SECRET` diberikan terpisah, jangan ditempel ke chat atau di-commit.

## Pengujian tanpa hardware dan tanpa Firebase
Server demo (`cd server`, `npm run dev`) + broker lokal (`npm run dev:broker`, atau Docker: `npm run broker:up` / `broker:down`, kontainer `parcelbox-broker`, tidak aktif otomatis) + simulator (`npm run dev:box`). Token demo: `demo:demo-001` (penghuni) dan `demo:demo-admin` (admin). Isi `MQTT_URL=mqtt://localhost:1883` di `server/.env` untuk mengaktifkan MQTT lokal.

## Yang masih menunggu
Langkah Firebase yang butuh Owner proyek (Firestore Jakarta, Auth Email/Password, service account, deploy rules; foto lewat Cloudinary (akun gratis, `CLOUDINARY_URL` di `server/.env`). Firebase Storage dan paket Blaze tidak dipakai) dan pembuatan admin pertama secara manual di konsol.
