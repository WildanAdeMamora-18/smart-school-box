# Permintaan ke sesi backend: kamar berkapasitas, validasi nama, dan Sign in with Google

> Dokumen serah terima dari sesi Flutter ke sesi backend. Bagian "Usulan" adalah **usulan**, bukan
> kontrak final: backend berhak mengubahnya, lalu memperbarui `docs/api.md`, `docs/firestore-schema.md`,
> `firestore.rules`, dan `firestore.indexes.json`. Aplikasi akan mengikuti kontrak final.

## 1. Latar belakang

### 1.1 Kamar berkapasitas dengan dropdown
Saat ini `users.room` adalah teks bebas dan `POST /users/register` tidak memvalidasinya. Akibatnya
nomor kamar tidak seragam ("1", "01", "Kamar 1") dan mudah salah ketik. Kebutuhan:

- Admin mengelola **data kamar**, termasuk **kapasitas per kamar**. Satu kamar bisa dihuni beberapa
  orang. Alasannya: mahasiswa A dan B sekamar (kamar 12). Bila A sedang kuliah, B harus bisa mengambil
  paket sendiri tanpa menunggu A meminta PIN. Karena itu **setiap penghuni punya akun sendiri**.
- Saat mendaftar, penghuni **memilih kamar dari dropdown**. Kamar yang sudah mencapai kapasitas
  **tidak tampil** lagi di dropdown.
- Kamar **dibebaskan saat penghuni `inactive`** (artinya sudah pindah).
- Bila admin lupa mengisi daftar kamar, pendaftar boleh **mengetik nomor kamar sendiri**, dengan
  panduan format yang jelas agar tidak terjadi salah tulis.

### 1.2 Nama penghuni yang benar
Kurir memilih penghuni dari dropdown di web (`GET /residents` → `label`) dan mencocokkannya dengan nama
di paket. Label dibentuk server dari `name` + `room`. Jika `name` salah, kurir tidak menemukan
penerimanya. Kasus nyata: akun Google "akunbelajar13490" milik Nixon Prayoga; bila nama diambil
otomatis dari akun Google, labelnya menjadi "Akunbelajar1…" dan tidak cocok dengan paket "Nixon".

### 1.3 Sign in with Google (hanya catatan; tidak butuh perubahan server)
Aplikasi menambahkan Masuk dengan Google (pemilih akun Android → Firebase Auth). Tidak ada endpoint
baru. Lihat bagian 5 untuk hal yang perlu dipastikan backend.

## 2. Keputusan produk (final dari pemilik produk)
1. Kapasitas diatur admin per kamar; tidak dibatasi satu orang.
2. Penghuni `pending` dan `active` **menghitung** terhadap kapasitas. `inactive` membebaskan tempat.
3. Bila daftar kamar kosong, pendaftar boleh mengetik nomor kamar (format dipandu).
4. Nama di profil harus **nama asli**; nama dari akun Google hanya saran.

## 3. Usulan kontrak

### 3.1 Format nomor kamar (satu aturan di klien dan server)
1–3 angka, boleh diikuti **satu huruf**. Contoh sah: `12`, `7`, `07`, `12A`.
Normalisasi: huruf dibesarkan, angka dipadatkan minimal 2 digit tanpa nol berlebih
(`7`→`07`, `007`→`07`, `12a`→`12A`). Regex: `^\d{1,3}[A-Za-z]?$`. Kata "Kamar" **tidak** ikut disimpan
(label menambahkannya: "Yoga A. · Kamar 12"). **Server tetap sumber kebenaran**: normalisasi dan validasi
ulang, jangan percaya klien.

### 3.2 Koleksi `rooms/{number}` (id dokumen = nomor ternormalisasi)
| Field | Tipe | Keterangan |
|---|---|---|
| `number` | string | mis. `12` |
| `capacity` | number | bilangan bulat, usulan 1–10 |
| `occupants` | number | jumlah penghuni `pending`+`active` di kamar ini; dijaga server dalam transaksi |
| `active` | bool | `false` = tidak muncul di pilihan pendaftaran |
| `autoCreated` | bool? | `true` bila dibuat otomatis saat pendaftaran (lihat 3.4) |
| `createdAt` / `updatedAt` | timestamp | |

Admin membaca koleksi ini langsung (snapshots) agar daftar dan keterisian real-time; semua penulisan lewat
server. Usulan aturan:
```
match /rooms/{roomId} {
  allow read: if signedIn() && isAdmin();
  allow write: if false;
}
```
Penghuni **tidak** membaca `rooms` langsung (lihat `GET /rooms`).

### 3.3 Endpoint
**Untuk pendaftar (Bearer ID token; profil belum perlu ada, email sudah terverifikasi, sama seperti `register`):**
| Endpoint | Fungsi |
|---|---|
| `GET /rooms` | `[{number, capacity, occupants}]` hanya kamar `active` yang **masih punya tempat** (`occupants < capacity`), urut nomor. Daftar kosong `[]` = admin belum mengisi kamar. Beri rate limit |

**Admin:**
| Endpoint | Fungsi |
|---|---|
| `POST /admin/rooms` | `{number, capacity}` → membuat satu kamar. 409 bila sudah ada |
| `POST /admin/rooms/range` | `{from, to, capacity}` (angka 1–999, `to >= from`, maks. 100 sekaligus) → membuat kamar `from..to` (dipadatkan 2 digit), yang sudah ada dilewati |
| `PATCH /admin/rooms/{number}` | `{capacity?, active?}`. 400 bila `capacity` < `occupants` saat ini |

Galat berbentuk `{error}` berbahasa Indonesia, mis.:
`Format kamar tidak sesuai. Contoh yang benar: 12, 07, atau 12A.` /
`Kapasitas tidak boleh kurang dari jumlah penghuni saat ini (2).` / `Kamar 12 sudah ada.`

### 3.4 Perubahan `POST /users/register`
Body tetap `{name, room}`. Server, **dalam satu transaksi** (mencegah dua orang merebut slot terakhir
bersamaan):
1. Validasi nama: setelah trim minimal 2 karakter; tolak bila mengandung `@` atau angka
   (400 `Tulis nama asli (huruf saja), bukan nama akun atau email.`).
2. Normalisasi dan validasi format kamar (400 bila tidak sesuai).
3. Bila koleksi `rooms` **kosong**: buat kamar tersebut otomatis (`capacity: 1`, `autoCreated: true`),
   agar pendaftaran tidak terblokir bila admin lupa mengisi kamar.
4. Bila `rooms` tidak kosong: kamar harus ada dan `active` (400 `Kamar XX tidak tersedia.`) dan
   `occupants < capacity` (**409** `Kamar XX sudah penuh.`).
5. Buat profil `pending` dan `occupants += 1`.
`label` dibentuk dari `name` + kamar ternormalisasi seperti sekarang.

### 3.5 Perubahan `PATCH /admin/users/{uid}`
- `room` baru: validasi sama seperti di atas; pindah kamar memindahkan hitungan (`-1` kamar lama, `+1`
  kamar baru) dalam satu transaksi.
- `status`: ke `inactive` → `occupants -= 1` (membebaskan tempat). Dari `inactive` ke `active` → cek
  kapasitas kamarnya; bila penuh **409** `Kamar XX sudah penuh.`. `pending` → `active` tidak mengubah hitungan.

### 3.6 Migrasi data lama
1. Normalisasi `users.room` yang ada ("1" → "01", "Kamar 3" → "03"; yang tidak bisa dinormalisasi
   diputuskan manual).
2. Buat dokumen `rooms` dari nomor yang dipakai; `capacity` awal = `max(1, jumlah penghuni pending+active)`;
   hitung `occupants`.
3. Perbarui `label` penghuni bila nomor kamarnya berubah.

## 4. Nama asli (kasus Nixon)
Yang dilakukan aplikasi:
- Layar "Lengkapi data" selalu meminta pengguna **mengetik/mengonfirmasi nama asli** dengan petunjuk "sesuai
  yang tertera pada paket (bukan nama akun atau email)". Nama dari akun Google hanya diisikan sebagai saran
  **bila terlihat seperti nama orang** (tanpa angka/`@`, bukan sama dengan bagian depan email, bukan satu
  kata huruf kecil). Selain itu kolom dibiarkan kosong.
- Validasi klien: tolak nama yang mengandung `@` atau angka.

Yang diminta dari backend:
- Validasi nama di server (3.4 butir 1) agar tidak bergantung pada klien.
- Admin sudah dapat memperbaiki nama lewat `PATCH /admin/users/{uid}` `{name}` (dan label ikut dibentuk
  ulang); mohon pastikan label **dibentuk ulang** pada perubahan `name`/`room`.
- Saat menyetujui, admin melihat nama, kamar, dan email pendaftar sehingga bisa memverifikasi kecocokan.

## 5. Catatan Sign in with Google untuk backend
- Token Google memuat `email_verified: true`, jadi `POST /users/register` lolos tanpa email verifikasi.
- Akun Google baru **tidak punya profil** sampai `register`; endpoint penghuni tetap mengembalikan 403 sampai
  `active`. Tidak ada perubahan.
- Mohon pastikan pengaturan Firebase Auth "link accounts that use the same email" tetap bawaan: penghuni lama
  yang mendaftar dengan email Gmail + kata sandi lalu masuk dengan Google akan memakai **UID yang sama**,
  sehingga profil dan PIN-nya tetap.
- Perlu dilakukan pemilik proyek di konsol (bukan backend): aktifkan provider Google, daftarkan SHA-1/SHA-256,
  unduh ulang `google-services.json`.

## 6. Pertanyaan terbuka
1. Batas kapasitas per kamar? (usulan 1–10.)
2. Menghapus kamar: cukup `active:false`, atau perlu `DELETE` (hanya bila `occupants == 0`)?
3. Kamar dibuat otomatis (3.4 butir 3) hanya bila **seluruh** koleksi kosong, atau juga bila nomor yang
   diketik tidak ada di daftar? (Pemilik produk hanya menyebut kasus daftar kosong; usulan: hanya kosong.)
4. `GET /rooms` perlu menyertakan `occupants`? (Aplikasi menampilkan "sisa N dari M"; bila tidak, cukup `capacity`/sisa.)
5. Apakah `rooms` dibaca admin lewat Firestore (usulan) atau perlu `GET /admin/rooms`?
6. Notifikasi ke penghuni saat admin memindahkan kamarnya? (Usulan: tidak perlu.)

## 7. Kriteria selesai (sisi backend)
- [ ] Koleksi `rooms` + aturan Firestore; indeks bila diperlukan.
- [ ] `GET /rooms`, `POST /admin/rooms`, `POST /admin/rooms/range`, `PATCH /admin/rooms/{number}` dengan galat sesuai 3.3.
- [ ] `POST /users/register` memvalidasi nama dan kamar secara transaksional (3.4).
- [ ] `PATCH /admin/users/{uid}` menjaga hitungan kamar dan memvalidasi pindah/aktifkan ulang (3.5).
- [ ] Migrasi data lama (3.6).
- [ ] `docs/api.md`, `docs/firestore-schema.md`, `firestore.rules` diperbarui, lalu disalin ke sesi Flutter.
- [ ] Server demo (`demo:`) mendukung hal yang sama agar bisa diuji tanpa Firebase.

## 8. Yang sudah dikerjakan sesi Flutter (menunggu kontrak final)
- Antarmuka `RoomRepository` dan implementasi **mock** yang meniru aturan di atas (kapasitas, `pending`+`active`
  menghitung, `inactive` membebaskan, 409 saat penuh, kamar otomatis bila daftar kosong).
- Layar pendaftaran: langkah 1 akun, langkah 2 verifikasi email, langkah 3 **Lengkapi data** (nama + dropdown kamar).
  Bila server belum mendukung kamar atau daftar kosong/gagal dimuat, kolom kamar jatuh kembali ke input manual
  berpanduan format.
- Layar admin **Penghuni → tab Kamar**: tambah kamar/rentang, kapasitas, aktif/nonaktif, daftar penghuni per kamar.
- Mode Firebase memakai `UnsupportedRoomRepository` sampai kontrak final ada; setelah itu klien mengisi
  implementasi Firebase (Firestore `rooms` untuk admin + `GET /rooms` untuk pendaftar).

## 9. Berkas yang dilampirkan ke sesi backend
Dokumen ini, `docs/kontrak/api.md`, `docs/kontrak/firestore-schema.md`, `firestore.rules`.
Jangan lampirkan `.env`, service account, atau kunci HMAC.
