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
| `GET /pins/status` | status PIN terakhir penghuni, **tanpa angka PIN** → `{status, issuedAt, expiresAt, usedAt}`. `status`: `none` (belum pernah meminta) \| `active` \| `used` (sudah dipakai di kotak) \| `expired` (dihitung dari `expiresAt`) \| `revoked` (dicabut: PIN baru atau akun dinonaktifkan). Waktu dalam epoch ms. Aplikasi sebaiknya membaca dokumen `pinStatus/{uid}` lewat snapshot Firestore (real-time) dan memakai endpoint ini sebagai cadangan |
| `GET /pin-settings` | durasi PIN yang berlaku saat ini dan batasnya → `{ttlMinutes, minMinutes: 5, maxMinutes: 1440}`. Penghuni aktif atau admin. Slider di aplikasi sebaiknya mengikuti `minMinutes`/`maxMinutes` dari sini |

| `GET /packages/{id}/photo` | URL foto sementara (15 menit) → `{url, expiresInSec}`; `url` bisa **relatif terhadap origin server** (skema + host + port, TANPA `/api`; contoh `/api/photos/<id>?exp=..&sig=..`), jadi gabungkan `http://host:3000` + `url`. Tautan sudah memuat tanda tangan di query, tidak perlu header Authorization. Hanya penerima paket atau admin; selain itu 404 |

## Pendaftaran penghuni (aplikasi Flutter)
Header: `Authorization: Bearer <Firebase ID token>`. Akun harus sudah login dan **email terverifikasi**; profil belum perlu ada.

| Endpoint | Fungsi |
|---|---|
| `GET /rooms` | pilihan kamar untuk dropdown → `[{number, capacity, occupants}]`, hanya kamar **aktif** yang **masih punya tempat**, urut nomor. `[]` berarti admin belum mengisi kamar (pendaftar boleh mengetik nomor kamar sendiri). Butuh email terverifikasi (403 bila belum) |
| `POST /users/register` | body `{name, room}`. `name`: huruf saja, 2–60 karakter (tolak angka/`@`: 400). `room`: format `^\d{1,3}[A-Za-z]?$` (mis. `12`, `7`, `12A`), **dinormalisasi server** (`7`→`07`, `12a`→`12A`; kata "Kamar" tidak disimpan). Dalam satu transaksi server mengklaim slot kamar: kamar tidak ada → 400 `Kamar XX tidak tersedia.` (kecuali mode longgar, lihat bawah), kamar nonaktif → 400, kamar penuh → **409** `Kamar XX sudah penuh.`. Membuat profil berstatus `pending` → `{id, status, label}`. 201 = profil baru, 200 = profil sudah ada (aman dipanggil ulang). Peran dan status ditentukan server. Maks 10 per jam per IP |

**Aturan kamar.** Satu kamar boleh dihuni beberapa penghuni (kapasitas 1–3, diatur admin). Penghuni `pending` dan `active` **menghitung** terhadap kapasitas; `inactive` membebaskan tempat. **Mode longgar:** selama admin belum membuat satu pun kamar, pendaftar boleh mengetik nomor kamar dan server membuatnya otomatis (kapasitas 2, `autoCreated: true`). Begitu admin membuat satu kamar, validasi menjadi ketat (kamar harus ada dan aktif). Paket milik penghuni sekamar ikut ditandai `picked` saat salah satu dari mereka membuka kotak.

Siklus status: `pending` → (admin) `active` atau `inactive` (ditolak); `active` ↔ `inactive`. Hanya `active` yang muncul di dropdown kurir dan bisa meminta PIN. Akun `pending`/`inactive` yang memanggil endpoint penghuni mendapat 403 (`Akun menunggu persetujuan admin.` / `Akun tidak aktif.`).

## Admin
| Endpoint | Fungsi |
|---|---|
| `PATCH /admin/users/{uid}` | body salah satu atau gabungan: `{status: "active"|"inactive", name, room}`. `room` dinormalisasi dan divalidasi seperti `register`; pindah kamar memindahkan hitungan, `inactive` membebaskan tempat, mengaktifkan kembali / pindah ke kamar penuh → **409**. Menyetujui, menolak, menonaktifkan, atau mengubah data penghuni → profil terbaru. Menonaktifkan otomatis mencabut PIN aktifnya (termasuk di kotak) dan mengirim notifikasi ke penghuni. Peran tidak bisa diubah; target harus penghuni (404 untuk admin). Daftar penghuni `pending` dibaca langsung dari Firestore |
| `POST /admin/rooms` | body `{number, capacity}` (kapasitas bilangan bulat 1–3) → 201 `{number, capacity}`. 409 `Kamar XX sudah ada.` |
| `POST /admin/rooms/range` | body `{from, to, capacity}` (angka 1–999, `to ≥ from`, maks. 100 sekaligus) → 201 `{created[], skipped[], capacity}`; kamar yang sudah ada dilewati |
| `PATCH /admin/rooms/{number}` | body `{capacity?, active?}` → `{number, capacity, occupants, active}`. 400 bila `capacity` < jumlah penghuni saat ini; 404 bila kamar tidak ada. `active:false` menyembunyikan kamar dari pilihan pendaftaran (tidak ada `DELETE`) |
| `PATCH /admin/pin-settings` | body `{"ttlMinutes": 120}` (bilangan bulat 5–1440; string atau desimal ditolak) → `{ttlMinutes}`. Berlaku untuk PIN yang dibuat **setelah** ini; PIN yang sudah terbit tidak berubah. 400 `Durasi PIN harus antara 5 dan 1440 menit.`, 403 bukan admin, 429 maks 10 per jam |
| `POST /admin/master-pin` | body `{ "pin": "12345678" }` (8 digit) atau `{}` untuk PIN acak yang dikembalikan sekali → `{pin}` / `{ok:true}`. Maks 5 kali per jam |

Admin membaca koleksi `rooms` langsung dari Firestore (keterisian real-time); penulisan hanya lewat endpoint di atas. Penghuni membaca paket dan log akses langsung dari Firestore (lihat `firestore-schema.md`); notifikasi lewat FCM.
