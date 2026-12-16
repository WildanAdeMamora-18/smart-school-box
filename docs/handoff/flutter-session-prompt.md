# Prompt sesi Flutter

> Tempel isi blok di bawah sebagai pesan pertama di sesi Claude yang baru (folder proyek Flutter), lalu lampirkan dokumen sesuai daftar di `README.md` folder ini.

```
Saya membangun aplikasi mobile (Flutter) untuk PENGHUNI KOS dalam proyek "Smart Parcel Box":
kotak paket kayu berbasis ESP32 di kos mahasiswa. Kurir memasukkan paket lewat lubang khusus dan
mencatatnya di web; penghuni mengambil paket memakai PIN sekali pakai yang diminta lewat aplikasi ini.
Backend (Express + Firebase) dan web kurir sudah dibangun di repo terpisah. Dokumen terlampir adalah
KONTRAK resmi antara aplikasi, server, dan Firestore.

## Tugas
Bangun aplikasi Flutter-nya. Saat ini saya BELUM punya akses ke proyek Firebase (butuh Owner), jadi
kerjakan dengan pendekatan MOCK-FIRST agar bisa dipresentasikan ke dosen sekarang:

1. Buat lapisan data berbentuk antarmuka (mis. AuthRepository, PackageRepository, PinRepository,
   AccessLogRepository, UserAdminRepository) dengan dua implementasi:
   - Mock: data palsu di memori (dipakai sekarang; JANGAN memanggil Firebase.initializeApp).
   - Firebase: sesuai kontrak (diisi nanti saat google-services.json tersedia).
   Beralih antar implementasi cukup lewat satu flag/tempat, tanpa mengubah layar.
2. Layar PIN boleh memakai server demo lokal (lihat docs/api.md): POST /api/pins/redeem dengan header
   "Authorization: Bearer demo:demo-001". Base URL dapat diubah lewat konfigurasi (emulator Android
   memakai http://10.0.2.2:3000).

## Layar yang dibutuhkan
Penghuni: masuk/daftar (email + verifikasi email), "Menunggu persetujuan admin", beranda (paket di
dalam kotak + tombol besar "Minta PIN"), layar PIN (angka besar, hitung mundur 30 menit, sekali pakai),
riwayat paket (dengan foto), riwayat pembukaan kotak (transparansi: siapa membuka, kapan), pengaturan
(tema, keluar).
Admin: persetujuan penghuni (daftar pending), kelola penghuni (ubah nama/kamar, nonaktifkan), ubah PIN
master, status kotak (online/offline) dan log akses.

## Desain
Modern, minimalis, bersih, tidak berlebihan (tanpa gradien/bayangan mencolok). Tema TERANG dan GELAP,
mengikuti pengaturan perangkat dengan tombol ganti manual. Satu warna aksen teal: terang #0f766e, gelap
#2dd4bf; latar terang #f7f7f5, gelap #0e0f11; kartu terang #ffffff, gelap #16181b; garis terang #e3e3de,
gelap #2a2d32. Tombol besar dan jelas, teks bahasa Indonesia.

## Aturan keras
- Ikuti kontrak di docs. JANGAN mengarang endpoint, field, atau perilaku. Jika ada yang kurang jelas,
  berhenti dan tanyakan ke saya (saya bawa ke sesi backend).
- PIN hanya ditampilkan sekali dan tidak boleh disimpan di penyimpanan lokal. Tidak ada rahasia
  (HMAC, kunci, service account) di aplikasi.
- Hanya penghuni dengan status "active" yang boleh meminta PIN; tangani 401/403/429 dengan pesan ramah.
- Klien TIDAK boleh menulis ke Firestore kecuali field fcmTokens di profil sendiri (lihat firestore.rules).

## Cara kerja
- Diskusikan rencana dan struktur terlebih dahulu (usulkan state management, struktur folder, paket),
  tunggu persetujuan saya, baru menulis kode.
- Jangan menjalankan `flutter build`/perintah berat berulang-ulang; beri tahu perintah yang harus saya
  jalankan sendiri.
- Buat file CLAUDE.md di proyek Flutter berisi ringkasan aturan di atas agar konsisten antar sesi.
- Commit hanya saat saya minta, TANPA baris Co-Authored-By atau nama Claude sebagai kontributor.
- Jawab dan beri komentar kode dalam bahasa Indonesia.
```
