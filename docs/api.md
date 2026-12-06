# API server

Base URL: `http://localhost:3000/api` (dev). Semua respons JSON; galat berbentuk `{ "error": "pesan" }`.

## Publik (web kurir), dengan rate limit
| Endpoint | Fungsi |
|---|---|
| `GET /health` | status server dan mode (`demo` / `firebase`) |
| `GET /meta` | `{boxId, couriers[]}` |
| `GET /residents` | `[{id, label}]` untuk dropdown |
| `POST /packages` | multipart: `residentId`, `courier` (wajib), `boxId`, `photo` (**wajib**, jpg/png/webp ≤ 3 MB; tanpa foto → 400). Nomor resi tidak lagi diminta. 201 → ringkasan paket |

## Penghuni (aplikasi Flutter)
Header: `Authorization: Bearer <Firebase ID token>` (mode demo: `demo:<id penghuni>`).

| Endpoint | Fungsi |
|---|---|
| `POST /pins/redeem` | buat PIN 6 digit, durasi sesuai pengaturan admin (bawaan 30 menit, 5–1440 menit), sekali pakai → `{pin, expiresAt, expiresInSec}`. Maks 6 kali per jam. PIN lama penghuni otomatis dicabut |
| `GET /pin-settings` | durasi PIN yang berlaku saat ini dan batasnya → `{ttlMinutes, minMinutes: 5, maxMinutes: 1440}`. Penghuni aktif atau admin. Slider di aplikasi sebaiknya mengikuti `minMinutes`/`maxMinutes` dari sini |

| `GET /packages/{id}/photo` | URL foto sementara (15 menit) → `{url, expiresInSec}`; `url` bisa **relatif terhadap origin server** (skema + host + port, TANPA `/api`; contoh `/api/photos/<id>?exp=..&sig=..`), jadi gabungkan `http://host:3000` + `url`. Tautan sudah memuat tanda tangan di query, tidak perlu header Authorization. Hanya penerima paket atau admin; selain itu 404 |

## Pendaftaran penghuni (aplikasi Flutter)
Header: `Authorization: Bearer <Firebase ID token>`. Akun harus sudah login dan **email terverifikasi**; profil belum perlu ada.

| Endpoint | Fungsi |
|---|---|
| `POST /users/register` | body `{name, room}`. Membuat profil berstatus `pending` → `{id, status, label}`. 201 = profil baru, 200 = profil sudah ada (aman dipanggil ulang). Peran dan status ditentukan server. Maks 10 per jam per IP |

Siklus status: `pending` → (admin) `active` atau `inactive` (ditolak); `active` ↔ `inactive`. Hanya `active` yang muncul di dropdown kurir dan bisa meminta PIN. Akun `pending`/`inactive` yang memanggil endpoint penghuni mendapat 403 (`Akun menunggu persetujuan admin.` / `Akun tidak aktif.`).

## Admin
| Endpoint | Fungsi |
|---|---|
| `PATCH /admin/users/{uid}` | body salah satu atau gabungan: `{status: "active"|"inactive", name, room}`. Menyetujui, menolak, menonaktifkan, atau mengubah data penghuni → profil terbaru. Menonaktifkan otomatis mencabut PIN aktifnya (termasuk di kotak) dan mengirim notifikasi ke penghuni. Peran tidak bisa diubah; target harus penghuni (404 untuk admin). Daftar penghuni `pending` dibaca langsung dari Firestore |
| `PATCH /admin/pin-settings` | body `{"ttlMinutes": 120}` (bilangan bulat 5–1440; string atau desimal ditolak) → `{ttlMinutes}`. Berlaku untuk PIN yang dibuat **setelah** ini; PIN yang sudah terbit tidak berubah. 400 `Durasi PIN harus antara 5 dan 1440 menit.`, 403 bukan admin, 429 maks 10 per jam |
| `POST /admin/master-pin` | body `{ "pin": "12345678" }` (8 digit) atau `{}` untuk PIN acak yang dikembalikan sekali → `{pin}` / `{ok:true}`. Maks 5 kali per jam |

Penghuni membaca paket dan log akses langsung dari Firestore (lihat `firestore-schema.md`); notifikasi lewat FCM.
