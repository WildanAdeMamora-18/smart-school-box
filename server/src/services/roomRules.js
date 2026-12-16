// Aturan kamar yang dipakai bersama oleh penyimpanan demo (memori) dan Firestore.
// Fungsi murni: hanya merencanakan perubahan hitungan penghuni, penulisannya dilakukan oleh store
// (di Firestore di dalam satu transaksi agar dua pendaftar tidak merebut slot terakhir bersamaan).
import { config } from '../config.js';
import { HttpError } from '../errors.js';

// Penghuni yang menempati kapasitas: menunggu persetujuan atau aktif. Nonaktif membebaskan tempat.
export const countsTowardRoom = (status) => status === 'pending' || status === 'active';

// Mode longgar: admin belum membuat satu pun kamar (hanya kamar otomatis, atau belum ada sama sekali).
// Pendaftar boleh mengetik kamar sendiri. Begitu admin membuat satu kamar, validasi menjadi ketat.
export const isLenient = (rooms) => rooms.every((r) => r.autoCreated === true);

// Mengembalikan daftar operasi [{number, delta, create?}] atau melempar HttpError.
//  getRoom(number) -> {capacity, occupants, active, autoCreated} | undefined
//  requireActive   -> kamar tujuan harus aktif (pendaftaran baru atau pindah kamar)
export function planRoomChanges({ oldCounted, oldRoom, newCounted, newRoom, getRoom, lenient, requireActive }) {
  const ops = [];
  if (oldCounted && newCounted && oldRoom === newRoom) return ops;

  if (oldCounted && oldRoom && getRoom(oldRoom)) ops.push({ number: oldRoom, delta: -1 });

  if (newCounted) {
    const room = getRoom(newRoom);
    if (!room) {
      if (!lenient) throw new HttpError(400, `Kamar ${newRoom} tidak tersedia.`);
      ops.push({ number: newRoom, delta: 1, create: { capacity: config.roomCapacity.autoDefault } });
    } else {
      if (requireActive && !room.active) throw new HttpError(400, `Kamar ${newRoom} tidak tersedia.`);
      if (room.occupants >= room.capacity) throw new HttpError(409, `Kamar ${newRoom} sudah penuh.`);
      ops.push({ number: newRoom, delta: 1 });
    }
  }
  return ops;
}
