# Skema Firestore

Region: `asia-southeast2` (Jakarta). Semua penulisan dilakukan server (Admin SDK);
klien Flutter hanya membaca sesuai `firestore.rules`.

## `users/{uid}`  (uid = Firebase Auth UID)
| Field | Tipe | Keterangan |
|---|---|---|
| `name` | string | nama lengkap |
| `label` | string | label tampil di dropdown kurir (mis. "Kamar 12" / inisial) |
| `room` | string | nomor kamar ternormalisasi (`07`, `12`, `12A`); lihat `rooms` |
| `role` | string | `resident` \| `admin` |
| `status` | string | `pending` (baru daftar) | `active` | `inactive` (ditolak/nonaktif). Akun tanpa status `active` ditolak |
| `email` | string | dari akun Firebase Auth |
| `createdAt` / `updatedAt` | timestamp | |
| `fcmTokens` | array<string> | token notifikasi (boleh diperbarui klien) |

## `packages/{id}`
| Field | Tipe | Keterangan |
|---|---|---|
| `residentId` | string | uid penerima |
| `courier` | string | ekspedisi (wajib) |
| `trackingNumber` | string? | tidak lagi diisi (selalu null); dipertahankan agar skema lama kompatibel |
| `photoPath` | string? | ID aset di Cloudinary (bukan URL); URL sementara diberikan server lewat `GET /api/packages/{id}/photo` |
| `status` | string | `waiting` (input kurir, belum terdeteksi sensor) \| `stored` (di dalam kotak) \| `picked` |
| `source` | string | `courier` \| `sensor` (tanpa data kurir) |
| `boxId` | string | |
| `createdAt` | timestamp | |
| `storedAt` | timestamp? | saat sensor mendeteksi paket masuk |
| `pickedAt` | timestamp? | |
| `pickedBy` | string? | uid pembuka |

## `pins/{id}`  (server saja)
`userId`, `type` (`user` \| `master`), `hash` (HMAC), `expiresAt`, `usedAt?`, `boxId`, `createdAt`.
PIN asli tidak pernah disimpan.

## `boxes/{boxId}`
`online` (bool), `lastSeen` (timestamp).

## `accessLogs/{id}`
| Field | Tipe | Keterangan |
|---|---|---|
| `boxId` | string | |
| `userId` | string? | pemilik PIN; kosong untuk percobaan gagal |
| `type` | string | `open_user` \| `open_master` \| `failed` \| `door_closed` \| `package_in` |
| `at` | timestamp | waktu kejadian di kotak |
| `syncedAt` | timestamp | waktu diterima server (log offline tertunda) |
| `distanceBefore` / `distanceAfter` | number? | bacaan HC-SR04 (cm) |

## Catatan implementasi (fase 4)
- `pins`: `hash`, `userId` (null untuk master), `type`, `boxId`, `expiresAt` (epoch ms atau null), `active` (bool), `usedAt?`, `revokedAt?`, `createdAt`.
- `accessLogs/{eventId}`: id dokumen = `eventId` dari kotak (menjamin tidak ada log ganda); `at` dan `syncedAt` bertipe timestamp.
- `packages`: `status` bergerak `waiting` → `stored` (sensor mendeteksi paket masuk) → `picked`. Paket yang masuk tanpa input kurir dibuat server dengan `source: "sensor"` dan `residentId: null`. Paket `waiting` hanya dicocokkan dengan sensor dalam 2 jam. `picked` diberikan saat event `door_closed` (sensor magnet) tiba dan jarak ultrasonik menunjukkan kotak kosong, bukan saat PIN dipakai; paket sensor tanpa penerima ikut `picked` pada saat itu. Koleksi `boxState/{boxId}` (pembukaan terakhir) hanya dipakai server dan tidak terbaca klien.
- `users`: dibuat oleh server lewat `POST /api/users/register`. Admin pertama dibuat **manual** di konsol dengan `role: "admin"` dan `status: "active"`. Profil penghuni yang dibuat manual juga wajib berstatus `active`. Daftar `pending` untuk admin: query `status == "pending"` diurutkan `createdAt` (memakai indeks di `firestore.indexes.json`).

## `rooms/{number}`  (id dokumen = nomor kamar ternormalisasi; hanya admin yang membaca, server yang menulis)
| Field | Tipe | Keterangan |
|---|---|---|
| `number` | string | `07`, `12`, `12A` (1–3 angka + satu huruf opsional) |
| `capacity` | number | 1–3 orang |
| `occupants` | number | jumlah penghuni `pending` + `active`; dijaga server dalam transaksi |
| `active` | bool | `false` = tidak muncul di pilihan pendaftaran |
| `autoCreated` | bool | `true` bila dibuat otomatis saat pendaftaran (mode longgar, kapasitas 2); kamar buatan admin `false` |
| `createdAt`, `updatedAt` | timestamp | |

Penghuni tidak membaca koleksi ini; mereka memakai `GET /api/rooms`.

## `pinStatus/{uid}`  (hanya pemilik yang membaca, server yang menulis)
Status PIN terakhir penghuni. **Tidak pernah memuat angka PIN atau hash.**
| Field | Tipe | Keterangan |
|---|---|---|
| `status` | string | `active` (baru diminta) \| `used` (kotak membukanya dengan PIN ini) \| `revoked` (dicabut: PIN baru menggantikan atau akun dinonaktifkan) |
| `issuedAt` | timestamp | saat PIN diminta |
| `expiresAt` | timestamp | batas berlaku; **kedaluwarsa dihitung klien**: `status == active` dan `expiresAt < sekarang` berarti kedaluwarsa (tidak ada pekerjaan terjadwal di server) |
| `usedAt` | timestamp? | saat kotak melapor PIN ini dipakai (`null` bila belum) |
| `updatedAt` | timestamp | |

Diperbarui server: saat `POST /pins/redeem` (`active`), saat event `open_user` dari kotak bila PIN yang dipakai sama dengan PIN aktif (`used`), dan saat penghuni dinonaktifkan (`revoked`). PIN lama yang sudah dicabut tidak mengubah status PIN yang lebih baru.

## `boxActivity/{id}` (riwayat pembukaan kotak, terbuka untuk penghuni aktif)
`boxId`, `type` (`opened` = dibuka penghuni, `opened_admin` = dibuka admin dengan PIN master), `actorLabel` (mis. "Yoga A. · Kamar 01"; "Admin" untuk PIN master), `at` (timestamp). Sengaja tanpa `userId`, PIN, hash, atau data sensor. Percobaan PIN gagal tidak dicatat di sini.

## `settings/pin` (hanya server yang menulis; klien tidak membaca langsung)
`ttlMinutes` (durasi PIN penghuni, 5–1440; bawaan 30 bila dokumen belum ada), `previousTtlMinutes`, `updatedBy` (uid admin), `updatedAt`. Klien membaca nilainya lewat `GET /api/pin-settings`, bukan Firestore.
Dokumen `pins` kini juga menyimpan `ttlMinutes` yang berlaku saat PIN dibuat (untuk audit).
