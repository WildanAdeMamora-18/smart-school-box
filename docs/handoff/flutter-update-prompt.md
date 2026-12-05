# Prompt pembaruan sesi Flutter

> Untuk sesi Flutter yang SUDAH berjalan (bukan sesi baru). Salin seluruh file kontrak di bawah ke proyek Flutter (mis. folder `docs/kontrak/`, timpa versi lama), lalu tempel blok prompt ini.

File yang disalin ke `docs/kontrak/` di proyek Flutter (semuanya dari repo backend):
- `docs/flutter-guide.md`
- `docs/api.md`
- `docs/firestore-schema.md`
- `firestore.rules`
- `firestore.indexes.json`

Jangan salin: `server/.env`, `serviceAccountKey.json`, atau kode `server/`.

```
Kontrak backend sudah diperbarui. Baca ulang semua file di docs/kontrak/ (flutter-guide.md, api.md,
firestore-schema.md, firestore.rules, firestore.indexes.json) dan anggap isinya menggantikan versi
sebelumnya. JANGAN menulis kode dulu; balas dengan analisis dan pertanyaan.

## Perubahan sejak versi sebelumnya
1. Durasi PIN penghuni diatur admin: 5 sampai 1440 menit, bawaan 30. Dibaca lewat
   GET /api/pin-settings dan diubah admin lewat PATCH /api/admin/pin-settings (bukan snapshot
   Firestore). Respons POST /api/pins/redeem sekarang {pin, expiresAt, expiresInSec}; hitung mundur
   memakai expiresAt, bukan angka 30 menit tetap. Ini sesuai permintaan yang sudah kita tulis di
   backend-pin-validity-request.md.
2. Foto paket tidak lagi di Firebase Storage, tetapi Cloudinary. Aplikasi tidak pernah mengakses
   Cloudinary. Ambil URL lewat GET /api/packages/{id}/photo; "url" bisa RELATIF terhadap base URL API
   dan hanya berlaku 15 menit (minta ulang bila kedaluwarsa).
3. Notifikasi buka kotak dikirim ke semua penghuni aktif dan admin kecuali pembukanya, berisi
   "Nama X. · Kamar NN telah membuka kotak paket." tanpa PIN atau data lain. Pembukaan dengan PIN
   master: penghuni menerima "Admin telah membuka kotak paket." Notifikasi paket baru hanya ke
   penghuni yang dituju kurir.
4. Koleksi baru boxActivity (riwayat siapa membuka kotak) boleh dibaca penghuni aktif dan admin.
5. Hanya Android; tidak ada iOS.
6. Semua error server berbentuk {"error": "..."}; 429 berarti kena rate limit.

## Yang saya minta dari Anda
1. Konfirmasi pemahaman singkat atas enam poin di atas, plus celah atau pertanyaan kontrak yang
   masih ada. Jangan mengarang endpoint atau field.
2. applicationId (nama paket Android) yang dipakai, dan cara mendapatkan SHA-1 dan SHA-256 debug key
   (mis. ./gradlew signingReport). Saya butuh keduanya untuk mendaftarkan aplikasi di konsol Firebase
   dan mengunduh google-services.json.
3. Daftar layar yang sudah dibuat dan panggilan API/Firestore yang dipakai tiap layar, mana yang
   masih mock dan mana yang sudah nyata, supaya urutan pengujian integrasi bisa disusun.
4. Konfirmasi bahwa token FCM disimpan ke users/{uid}.fcmTokens lewat Firestore langsung (satu-satunya
   field yang boleh diubah klien).
5. Bila ada layar yang butuh data yang belum disediakan server, tulis sebagai permintaan kontrak
   (format seperti backend-pin-validity-request.md) agar dibahas di sesi backend sebelum diimplementasi.

Aturan yang tetap berlaku: diskusi dulu sebelum kode, jangan jalankan flutter build berulang, commit
hanya saat saya minta tanpa Co-Authored-By atau nama Claude, jawab dalam bahasa Indonesia.
```
