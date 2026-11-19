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
`status`: `waiting` (kurir sudah input, belum masuk kotak), `stored` (di dalam kotak), `picked` (sudah diambil). Query ini memakai indeks di `firestore.indexes.json` (harus sudah di-deploy).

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
| Kotak paket dibuka | orang lain membuka kotak saat paket Anda masih di dalam; isi menyebut siapa | `boxId` |

Admin juga menerima "PIN master digunakan" dan "Paket masuk tanpa data".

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
| `pins` | tidak bisa | tidak bisa | hanya server |

Mengelola penghuni (admin): query `users` dengan `where('role', isEqualTo: 'resident')`, lalu pisahkan `pending` / `active` / `inactive` dari field `status` di klien. Daftar tunggu diurutkan `createdAt` dengan `where('status', isEqualTo: 'pending')` (indeks sudah ada).

## Tipe data di Dart
- Field waktu di Firestore (`createdAt`, `storedAt`, `pickedAt`, `at`, `syncedAt`, `lastSeen`) bertipe `Timestamp` → pakai `.toDate()`.
- Respons `POST /pins/redeem`: `expiresAt` adalah **epoch milidetik (int)** dalam JSON, bukan Timestamp.
- Paket menyimpan `photoPath` (bukan URL). `hasPhoto = photoPath != null`; URL diambil lewat `GET /packages/{id}/photo` (404 jika tidak ada foto).
- Nama field ekspedisi di dokumen paket adalah `courier`.

## Transparansi: siapa membuka kotak
Keputusan: nama pembuka kotak terlihat oleh semua penghuni, tanpa data lain (PIN, ID, sensor).
- **Notifikasi:** judul "Kotak paket dibuka", isi `"<label> telah membuka kotak paket."` (mis. "Yoga A. · Kamar 01 telah membuka kotak paket."), `data: {boxId}`.
- **Riwayat (layar "Aktivitas kotak")** untuk penghuni aktif dan admin: `FirebaseFirestore.instance.collection('boxActivity').orderBy('at', descending: true).limit(50).snapshots()`. Field: `actorLabel`, `type` (`opened` / `opened_admin`), `at` (Timestamp). Tampilkan "<actorLabel> membuka kotak" + waktu.
- Riwayat pribadi tetap dari `accessLogs` (hanya milik sendiri; admin melihat semua).
