# Permintaan ke sesi backend: durasi PIN dapat diatur (maks. 1 hari)

> Dokumen serah terima dari sesi Flutter ke sesi backend. Berisi kebutuhan, usulan kontrak, dan
> pertanyaan terbuka. Semua yang tertulis di bagian "Usulan" adalah **usulan**, bukan kontrak final:
> backend berhak mengubahnya, lalu memperbarui `docs/api.md` dan `docs/firestore-schema.md`.
> Aplikasi Flutter akan mengikuti kontrak final.

## 1. Latar belakang dan kebutuhan
Saat ini PIN penghuni (`POST /api/pins/redeem`) berlaku **30 menit, nilai tetap di server**.

Permintaan dosen pembimbing: durasi PIN dapat **diatur**, dengan **batas maksimum 1 hari (24 jam)**,
agar konsepnya mirip *kode pembayaran / top up* (mis. Shopee): kode dibuat, berlaku untuk jangka
waktu tertentu, dipakai sekali, lalu kedaluwarsa.

Kebutuhan fungsional:
1. **Admin** dapat mengatur durasi berlaku PIN penghuni.
2. Rentang: minimum dan maksimum **1440 menit (1 hari)**. Usulan minimum: 5 menit.
3. Berlaku untuk PIN yang dibuat **setelah** pengaturan disimpan; PIN yang sudah terbit tidak berubah.
4. PIN tetap **sekali pakai**, tetap **6 digit**, dan meminta PIN baru tetap **mencabut PIN lama**.
5. Aplikasi menampilkan hitung mundur dari `expiresAt` yang dikembalikan server (sudah berlaku sekarang).

Di luar cakupan: durasi PIN master (8 digit, kontraknya tetap), dan durasi per penghuni (satu nilai
global untuk semua penghuni cukup).

## 2. Kondisi aplikasi Flutter saat ini
- Layar admin baru: **Kotak → Status & PIN → "Durasi PIN penghuni"** (slider langkah 5 menit, 5–1440
  menit, plus pilihan cepat 15 mnt / 30 mnt / 1 / 3 / 6 / 12 / 24 jam).
- Saat ini **hanya berfungsi di mock**. Antarmukanya sudah siap, tinggal diisi implementasi sungguhan:
  ```dart
  Stream<int> watchPinValidityMinutes();
  Future<void> setPinValidityMinutes(int minutes);
  ```
- Layar PIN **tidak mengandalkan angka tetap**: total durasi dihitung dari `expiresAt` respons server,
  dan hitung mundur menampilkan format `J:MM:DD` bila lebih dari 1 jam.
- Batas 5–1440 di aplikasi adalah asumsi sementara; angka final milik backend (aplikasi akan membaca
  batas dari server bila disediakan, lihat pertanyaan 1).

## 3. Usulan kontrak

### 3.1 Mengatur durasi (admin)
| Endpoint | Fungsi |
|---|---|
| `PATCH /api/admin/pin-settings` | body `{ "ttlMinutes": 120 }`. Admin saja. Menyimpan durasi PIN penghuni. → `200 { "ttlMinutes": 120 }` |

Validasi dan galat yang diharapkan:
| Kondisi | Kode | Pesan (`{error}`) |
|---|---|---|
| bukan admin | 403 | ditolak seperti endpoint admin lain |
| `ttlMinutes` bukan bilangan bulat, `< 5`, atau `> 1440` | 400 | mis. `Durasi PIN harus antara 5 dan 1440 menit.` |
| terlalu sering mengubah (opsional) | 429 | |

Pesan galat sebaiknya berbahasa Indonesia dan ramah pengguna karena ditampilkan apa adanya di aplikasi.

### 3.2 Membaca durasi yang berlaku
Pilih salah satu (backend yang memutuskan):
- **A. Dokumen Firestore** `settings/pin` (hanya baca untuk klien, ditulis server):
  `{ ttlMinutes: number, updatedAt: Timestamp }`. Aplikasi memakai `snapshots()` sehingga admin dan
  penghuni langsung melihat perubahan. *Pilihan yang disarankan*, konsisten dengan pola data lain.
- **B. Endpoint** `GET /api/pin-settings` → `{ ttlMinutes, minMinutes, maxMinutes }`.

Aturan Firestore bila memakai A (usulan):
```
match /settings/{docId} {
  allow read: if signedIn() && (isAdmin() || isActiveResident());
  allow write: if false;
}
```
Penghuni hanya perlu membaca nilai ini bila ingin menampilkan "PIN berlaku X" sebelum meminta PIN;
bila backend tidak ingin membukanya, cukup admin saja (penghuni tetap melihat hitung mundur dari
`expiresAt`).

### 3.3 Perilaku `POST /api/pins/redeem` (perubahan)
- `expiresAt = now + ttlMinutes` memakai nilai tersimpan **saat PIN dibuat**.
- Format respons **tidak berubah**: `{pin, expiresAt, expiresInSec}` (`expiresAt` epoch milidetik).
  Aplikasi membaca durasi dari `expiresAt`/`expiresInSec`, jadi tidak perlu field baru.
- Batas 6 permintaan per jam per penghuni: mohon dipertimbangkan ulang (lihat pertanyaan 3).

## 4. Dampak yang perlu dicek backend
1. **Firmware / ESP32:** apakah kotak memvalidasi `expiresAt` sendiri atau hanya mencocokkan hash?
   Pada durasi hingga 24 jam, perhatikan **jam (RTC/NTP) di kotak** dan kotak yang **offline**: PIN
   yang sudah kedaluwarsa tidak boleh diterima, PIN yang masih berlaku harus tetap diterima.
   Periksa `docs/mqtt-protocol.md` dan `server/dev/fake-box.js`.
2. **Penyimpanan PIN di kotak:** PIN yang hidup 24 jam berarti hash tersimpan lebih lama di kotak.
   Pastikan pencabutan (PIN baru, penghuni dinonaktifkan) tetap sampai ke kotak.
3. **Pembersihan data:** koleksi `pins` perlu dibersihkan setelah kedaluwarsa (TTL policy Firestore
   atau job terjadwal) bila belum ada.
4. **Skema `pins/{id}`:** `expiresAt` sudah ada. Pertimbangkan menyimpan `ttlMinutes` pada dokumen PIN
   untuk audit.
5. **Keamanan:** PIN berumur panjang lebih berisiko bila terlihat orang lain. Aplikasi sudah
   menampilkan PIN hanya sekali, tidak menyimpannya di perangkat, dan meminta PIN baru mencabut yang
   lama. Mohon backend memastikan PIN tetap **sekali pakai** dan hash HMAC tetap dipakai.
6. **Notifikasi (opsional):** tidak ada perubahan; pembukaan kotak tetap memicu "Kotak paket dibuka".

## 5. Pertanyaan terbuka untuk backend
1. Batas minimum dan maksimum final? (usulan: 5 dan 1440 menit). Perlukah server mengirim batas
   ini ke klien agar slider mengikuti server?
2. Pembacaan durasi: opsi **A** (Firestore `settings/pin`) atau **B** (endpoint)? Bolehkah penghuni
   membacanya?
3. Batas 6 PIN per jam: tetap atau diubah? Dengan PIN berumur panjang dan pencabutan otomatis, batas
   ini bisa tetap, tetapi mohon konfirmasi.
4. Apakah firmware sudah aman untuk durasi 24 jam dan kotak offline (butir 4.1)?
5. Apakah perubahan durasi perlu dicatat (audit: siapa, kapan, nilai lama/baru)?

## 6. Kriteria selesai (sisi backend)
- [ ] `PATCH /api/admin/pin-settings` (atau padanan) dengan validasi dan galat sesuai bagian 3.1.
- [ ] Mekanisme baca durasi (3.2) dan aturan Firestore diperbarui bila perlu.
- [ ] `POST /pins/redeem` memakai durasi tersimpan; `expiresAt` benar sampai 24 jam.
- [ ] Verifikasi firmware/kotak untuk PIN berumur hingga 24 jam.
- [ ] `docs/api.md` dan `docs/firestore-schema.md` diperbarui, lalu disalin ulang ke sesi Flutter.
- [ ] Server demo (`demo:demo-001`) mendukung hal yang sama agar bisa diuji tanpa Firebase.

## 7. Yang akan dikerjakan sesi Flutter setelah kontrak final
- Mengisi implementasi Firebase `watchPinValidityMinutes` / `setPinValidityMinutes` sesuai kontrak.
- Menyesuaikan batas slider dengan batas dari server, bila disediakan.
- Menyesuaikan penanganan galat 400/403/429 pada layar pengaturan.

## 8. Berkas yang perlu dilampirkan ke sesi backend
`docs/handoff/backend-pin-validity-request.md` (dokumen ini), `docs/api.md`,
`docs/firestore-schema.md`. Jangan lampirkan `.env`, service account, atau kunci HMAC.
