# Panduan integrasi Flutter

Aplikasi penghuni berbicara dengan dua pihak: **Firestore** (membaca data, menyimpan token notifikasi) dan **server Express** (hal yang tidak boleh dilakukan klien, yaitu membuat PIN dan mengambil URL foto). Skema data ada di `firestore-schema.md`, endpoint di `api.md`.

## 1. Persiapan
Paket: `firebase_core`, `firebase_auth`, `cloud_firestore`, `firebase_messaging`, `http`.
Hubungkan ke proyek `smart-parcel-box-c8ef0` dengan `flutterfire configure`. Aktifkan **Email/Password** di Authentication.

> Fingerprint SHA-1/SHA-256 tidak diperlukan untuk Email/Password, Firestore, dan FCM.

## 2. Login dan profil
Alur akun baru:
1. Daftar dengan Firebase Auth (Email/Password), lalu **kirim email verifikasi** (`user.sendEmailVerification()`). Server menolak pendaftaran sebelum email terverifikasi (403).
2. Panggil `POST /api/users/register` dengan `{name, room}` (token login di header). Server membuat `users/{uid}` berstatus `pending`. Aman dipanggil ulang.
3. Tampilkan layar **"Menunggu persetujuan admin"**. Pantau dokumennya sendiri: `FirebaseFirestore.instance.collection('users').doc(uid).snapshots()`. Saat `status` menjadi `active`, masuk ke beranda; jika `inactive`, tampilkan "pendaftaran belum dapat disetujui".
4. Dokumen profil **tidak bisa dibuat atau diubah klien** (kecuali `fcmTokens`; lihat `firestore.rules`).

Cek peran setelah login: baca `users/{uid}.role` (`resident` atau `admin`) dan tampilkan layar yang sesuai.

## 3. Minta PIN
```dart
Future<({String pin, DateTime expiresAt})> redeemPin() async {
  final token = await FirebaseAuth.instance.currentUser!.getIdToken();
  final res = await http.post(
    Uri.parse('$apiBase/api/pins/redeem'),
    headers: {'Authorization': 'Bearer $token'},
  );
  final body = jsonDecode(res.body);
  if (res.statusCode != 201) throw Exception(body['error']);
  return (
    pin: body['pin'] as String,
    expiresAt: DateTime.fromMillisecondsSinceEpoch(body['expiresAt'] as int),
  );
}
```
- PIN 6 digit, **sekali pakai**, berlaku 30 menit. Tampilkan dengan hitung mundur dari `expiresAt`.
- PIN hanya dikembalikan **sekali**; server tidak menyimpannya. Jangan simpan di penyimpanan lokal.
- Meminta PIN baru otomatis mencabut yang lama. Maksimal 6 kali per jam (HTTP 429).
- Kode galat: `401` belum login, `403` akun tidak aktif, `429` terlalu sering.

## 4. Daftar paket (real-time)
```dart
FirebaseFirestore.instance
  .collection('packages')
  .where('residentId', isEqualTo: uid)
  .orderBy('createdAt', descending: true)
  .snapshots();
```
`status`: `waiting` (kurir sudah input, belum masuk kotak), `stored` (di dalam kotak), `picked` (sudah diambil). Query ini memakai indeks di `firestore.indexes.json` (harus sudah di-deploy). Lihat bagian "Foto paket" di akhir dokumen untuk perubahan penyimpanan foto.

Foto: panggil `GET /api/packages/{id}/photo` dengan token yang sama → `{url, expiresInSec: 900}`. URL berlaku 15 menit, jangan di-cache lebih lama.

## 4b. Riwayat pembukaan kotak
```dart
FirebaseFirestore.instance
  .collection('accessLogs')
  .where('userId', isEqualTo: uid)
  .orderBy('at', descending: true)
  .snapshots();
```
`type`: `open_user`, `open_master`, `failed`, `door_closed`, `package_in`. Penghuni hanya bisa membaca log miliknya sendiri.

## 5. Notifikasi (FCM)
Simpan token perangkat ke profil (diizinkan aturan Firestore, hanya field `fcmTokens`):
```dart
final token = await FirebaseMessaging.instance.getToken();
await FirebaseFirestore.instance.collection('users').doc(uid)
  .update({'fcmTokens': FieldValue.arrayUnion([token])});
```
Hapus token saat logout (`arrayRemove`). Pesan yang dikirim server:

| Judul | Kapan | `data` |
|---|---|---|
| Paket baru masuk | kurir menginput paket untuk Anda | `packageId` |
| Paket sudah di kotak | sensor mendeteksi paketnya masuk | `packageId` |
| Kotak paket dibuka | siapa pun membuka kotak, termasuk dengan PIN master (isi "Admin telah membuka kotak paket."); dikirim ke semua penghuni aktif dan admin, kecuali pembukanya | `boxId` |
| PIN berhasil dipakai | hanya ke pembuka (penghuni), saat PIN benar dipakai di keypad | `boxId` |
| Pintu kotak tertutup | **sensor magnet pintu** melaporkan pintu dibuka lalu ditutup; dikirim ke pembuka (admin bila dibuka dengan PIN master). Isi menyebut apakah paket ditandai diambil, masih ada paket, atau kotak kosong | `boxId`, `packagesPicked` |
| Paket masuk tanpa data | sensor mendeteksi paket masuk tanpa input kurir; dikirim ke **semua penghuni aktif dan admin** | `boxId`, `packageId` |

Admin juga menerima "PIN master digunakan".

**Kapan paket menjadi `picked`:** bukan saat PIN dipakai, melainkan saat pintu ditutup (sensor magnet) **dan** sensor ultrasonik menunjukkan kotak kosong (`distanceAfter` >= 20 cm). Bila masih ada benda di dalam, paket tetap `stored`. Paket tanpa penerima (tercatat sensor) ikut `picked` pada saat yang sama. Aplikasi cukup membaca `status` paket.

Pesan dikirim dengan prioritas tinggi dan TTL 1 jam; token yang ditolak FCM dibuang server dari `fcmTokens`.

## 6. Saran layar
1. Beranda: paket di dalam kotak + tombol besar "Minta PIN".
2. Layar PIN: angka besar, hitung mundur 30 menit, tombol minta ulang.
3. Riwayat paket (dengan foto) dan riwayat pembukaan kotak (transparansi).
4. Admin: ubah PIN master (`POST /api/admin/master-pin`), lihat log, status kotak (`boxes/{id}.online`).

## Layar admin (peran `admin`)
- **Persetujuan:** baca `users` dengan `where('status', isEqualTo: 'pending').orderBy('createdAt')`, lalu setujui/tolak dengan `PATCH /api/admin/users/{uid}` (`{"status": "active"}` atau `{"status": "inactive"}`).
- **Kelola penghuni:** ubah nama/kamar dengan `PATCH` yang sama; nonaktifkan penghuni yang pindah (PIN aktifnya otomatis dicabut).
- Boleh ada lebih dari satu admin. Admin dibuat **manual** di konsol Firebase (`role: "admin"`, `status: "active"`); tidak ada endpoint untuk menjadikan seseorang admin.

## Hak baca klien (ringkasan `firestore.rules`)
| Koleksi | Penghuni | Admin | Catatan |
|---|---|---|---|
| `users/{uid}` | hanya profil sendiri | **semua profil** | penghuni boleh `update` hanya field `fcmTokens` miliknya |
| `packages` | hanya `residentId == uid` | **semua paket** | paket dari sensor (`residentId: null`) hanya terlihat admin |
| `accessLogs` | hanya `userId == uid` | **semua log** | |
| `boxes/{id}` | baca (setelah login) | baca | status `online`, `lastSeen` |
| `rooms/{number}` | tidak bisa (pakai `GET /api/rooms`) | **semua kamar** | keterisian real-time; tulis hanya lewat server |
| `pins` | tidak bisa | tidak bisa | hanya server |

Mengelola penghuni (admin): query `users` dengan `where('role', isEqualTo: 'resident')`, lalu pisahkan `pending` / `active` / `inactive` dari field `status` di klien. Daftar tunggu diurutkan `createdAt` dengan `where('status', isEqualTo: 'pending')` (indeks sudah ada).

## Tipe data di Dart
- Field waktu di Firestore (`createdAt`, `storedAt`, `pickedAt`, `at`, `syncedAt`, `lastSeen`) bertipe `Timestamp` → pakai `.toDate()`.
- Respons `POST /pins/redeem`: `expiresAt` adalah **epoch milidetik (int)** dalam JSON, bukan Timestamp.
- Paket menyimpan `photoPath` (bukan URL). `hasPhoto = photoPath != null`; URL diambil lewat `GET /packages/{id}/photo`. Paket input kurir SELALU berfoto (wajib); `photoPath` bisa null hanya untuk paket yang tercatat sensor tanpa input kurir. `trackingNumber` tidak lagi diisi (null), jangan ditampilkan.
- Nama field ekspedisi di dokumen paket adalah `courier`.

## Transparansi: siapa membuka kotak
Keputusan: nama pembuka kotak terlihat oleh semua penghuni, tanpa data lain (PIN, ID, sensor).
- **Notifikasi:** dikirim ke semua penghuni aktif dan admin, kecuali pembuka kotak. Judul "Kotak paket dibuka", isi `"<label> telah membuka kotak paket."` (mis. "Yoga A. · Kamar 01 telah membuka kotak paket."), `data: {boxId}`.
- **Riwayat (layar "Aktivitas kotak")** untuk penghuni aktif dan admin: `FirebaseFirestore.instance.collection('boxActivity').orderBy('at', descending: true).limit(50).snapshots()`. Field: `actorLabel`, `type` (`opened` / `opened_admin`), `at` (Timestamp). Tampilkan "<actorLabel> membuka kotak" + waktu.
- Riwayat pribadi tetap dari `accessLogs` (hanya milik sendiri; admin melihat semua).

## Durasi PIN (diatur admin)
- Baca: `GET /api/pin-settings` (token login; penghuni aktif atau admin) → `{ttlMinutes, minMinutes, maxMinutes}` (kini 5 dan 1440). Ikuti batas dari server untuk slider; jangan menulis angka tetap di aplikasi. Tidak ada pembaruan real-time: baca saat layar dibuka dan setelah menyimpan.
- Ubah (admin): `PATCH /api/admin/pin-settings` dengan `{"ttlMinutes": 120}` (bilangan bulat). Galat 400/403/429 berisi pesan berbahasa Indonesia di `{error}`.
- Berlaku untuk PIN yang dibuat sesudahnya. Layar PIN tetap menghitung mundur dari `expiresAt`/`expiresInSec` pada respons `POST /pins/redeem`.
- Koleksi `settings` tidak dibaca klien (aturan Firestore menolaknya); jangan memakai `snapshots()` untuk pengaturan ini.

## Foto paket (disimpan di Cloudinary, bukan Firebase Storage)
- Aplikasi **tidak pernah** mengakses Cloudinary dan tidak memegang kunci apa pun. Dokumen paket hanya menyimpan `photoPath` (ID aset); `hasPhoto = photoPath != null`.
- Ambil foto: `GET /api/packages/{id}/photo` (token login) → `{url, expiresInSec: 900}`. **`url` bisa relatif** (mis. `/api/photos/<id>?exp=...&sig=...`): jika diawali `/`, gabungkan dengan **origin server** (mis. `http://host:3000`, jangan tambah `/api` lagi karena sudah ada di `url`), lalu tampilkan dengan `Image.network` tanpa header tambahan.
- Tautan berlaku 15 menit; jangan di-cache lebih lama. Setelah kedaluwarsa, panggil ulang endpoint di atas (403 `Tautan foto tidak valid atau sudah kedaluwarsa.`).
- Mode demo: `url` berupa jalur `/uploads/...` dari server demo; perlakuannya sama.

## Kamar berkapasitas (pendaftaran dan admin)
- Pendaftaran 3 langkah: akun, verifikasi email, lalu **Lengkapi data** (nama asli + kamar). Setelah masuk, muat pilihan kamar dari `GET /api/rooms` dan tampilkan dropdown `Kamar 12 · sisa 1 dari 2` (`capacity - occupants`). Daftar `[]` berarti admin belum mengisi kamar: tampilkan input manual dengan panduan format (`12`, `07`, `12A`, tanpa kata "Kamar").
- Server yang menormalisasi dan menentukan hasil; tampilkan pesan `{error}` apa adanya: 400 (format/kamar tidak tersedia/nama tidak valid), **409 kamar penuh** (muat ulang daftar kamar).
- Nama: minta **nama asli sesuai yang tertera di paket**; nama dari akun Google hanya saran dan jangan diisikan bila tampak seperti nama akun (ada angka/@). Server menolak nama berisi angka atau `@`.
- Admin: baca koleksi `rooms` lewat snapshot Firestore (hanya admin); tulis lewat `POST /admin/rooms`, `POST /admin/rooms/range`, `PATCH /admin/rooms/{number}`. Kapasitas 1–3. Jangan membuat kamar lewat klien.
- Paket sekamar: saat salah satu penghuni membuka kotak, paket `stored` milik teman sekamarnya ikut menjadi `picked` (`pickedBy` = pembuka). Notifikasi paket baru tetap hanya ke penghuni yang dipilih kurir.

## Status PIN (`pinStatus`) dan konfirmasi PIN terpakai
Gantikan pencocokan label di `boxActivity` dengan dokumen `pinStatus/{uid}` (lihat `firestore-schema.md`):
- Pasang snapshot pada `pinStatus/{uid}` milik sendiri. Statusnya: `active`, `used`, `revoked`; `expired` dihitung sendiri (`active` dan `expiresAt` sudah lewat).
- Layar PIN: saat berubah ke `used`, tampilkan "PIN berhasil dipakai, kotak dibuka <usedAt>". Bila `active` lewat `expiresAt` tanpa dipakai, tampilkan "PIN kedaluwarsa".
- Beranda: kartu "PIN aktif sampai HH.mm" bila `active` dan belum lewat. Karena status ada di server, tampilan ini tetap benar setelah aplikasi ditutup atau login di perangkat lain. **Angka PIN tidak ada di dokumen ini.**
- Offline: snapshot Firestore dilayani dari cache; gunakan `metadata.isFromCache` untuk menandai data yang mungkin belum terbaru.
- Cadangan: `GET /api/pins/status` (lihat `api.md`).
- Notifikasi baru: pembuka kotak menerima FCM "PIN berhasil dipakai" (sebelumnya hanya orang lain yang diberi tahu). Kontrak `data` berisi `boxId`.
- "Lihat PIN lagi" boleh ditahan di memori proses selama PIN `active` (tidak ke disk, tidak ke Firestore); hilang saat `used`, kedaluwarsa, atau aplikasi ditutup.
