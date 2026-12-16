import { COURIERS, config } from './config.js';
import { HttpError } from './errors.js';

const BOX_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

// Mengenali tipe gambar dari isi file, bukan dari header yang dikirim klien.
function sniffImage(buf) {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length > 8 && buf.subarray(0, 8).equals(png)) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

export function parsePackageInput(body, file, defaultBoxId) {
  const residentId = String(body.residentId ?? '').trim();
  const courier = String(body.courier ?? '').trim();
  const boxId = String(body.boxId ?? '').trim() || defaultBoxId;

  if (!residentId || residentId.length > 128) throw new HttpError(400, 'Pilih nama penerima.');
  if (!COURIERS.includes(courier)) throw new HttpError(400, 'Pilih ekspedisi yang tersedia.');
  if (!BOX_ID_RE.test(boxId)) throw new HttpError(400, 'ID kotak tidak valid.');

  // Foto wajib sebagai bukti paket yang dimasukkan kurir.
  if (!file) throw new HttpError(400, 'Foto paket wajib diisi.');
  const kind = sniffImage(file.buffer);
  if (!kind) throw new HttpError(400, 'Foto harus berformat JPG, PNG, atau WebP.');
  const photo = { buffer: file.buffer, ...kind };

  // Nomor resi tidak lagi diminta (tetap disimpan null agar skema lama kompatibel).
  return { residentId, courier, trackingNumber: null, boxId, photo };
}

const NAME_RE = /^[\p{L}][\p{L} .'-]{1,59}$/u;
const ROOM_RE = /^\d{1,3}[A-Za-z]?$/;

// "Rina Aulia" + "12" -> "Rina A. · Kamar 12" (nama belakang disingkat untuk dropdown publik)
export function makeLabel(name, room) {
  const parts = name.trim().split(/\s+/);
  const short = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
  return `${short} · Kamar ${room}`;
}

function cleanName(value) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!NAME_RE.test(name)) throw new HttpError(400, 'Tulis nama asli (huruf saja, 2–60 karakter), bukan nama akun atau email.');
  return name;
}

// Nomor kamar: 1–3 angka, boleh diikuti satu huruf (12, 7, 07, 12A). Disimpan ternormalisasi:
// angka minimal 2 digit tanpa nol berlebih, huruf kapital ("7" -> "07", "12a" -> "12A").
export function normalizeRoom(value) {
  const raw = String(value ?? '').trim();
  const match = ROOM_RE.exec(raw);
  const digits = match ? parseInt(raw, 10) : 0;
  if (!match || digits < 1) {
    throw new HttpError(400, 'Format kamar tidak sesuai. Contoh yang benar: 12, 07, atau 12A.');
  }
  return String(digits).padStart(2, '0') + raw.slice(-1).replace(/\d/, '').toUpperCase();
}

const cleanRoom = normalizeRoom;

export function cleanCapacity(value) {
  const { min, max } = config.roomCapacity;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, `Kapasitas harus bilangan bulat ${min}–${max}.`);
  }
  return value;
}

export function parseRoomInput(body) {
  return { number: normalizeRoom(body?.number), capacity: cleanCapacity(body?.capacity) };
}

// Rentang kamar bernomor murni (tanpa huruf): from..to, maksimal 100 sekaligus.
export function parseRoomRange(body) {
  const { from, to } = body ?? {};
  const ok = (n) => Number.isInteger(n) && n >= 1 && n <= 999;
  if (!ok(from) || !ok(to) || to < from) throw new HttpError(400, 'Rentang kamar tidak valid (angka 1–999, akhir ≥ awal).');
  if (to - from + 1 > 100) throw new HttpError(400, 'Maksimal 100 kamar sekaligus.');
  const numbers = Array.from({ length: to - from + 1 }, (_, i) => normalizeRoom(String(from + i)));
  return { numbers, capacity: cleanCapacity(body?.capacity) };
}

export function parseRoomPatch(body) {
  const patch = {};
  if (body?.capacity !== undefined) patch.capacity = cleanCapacity(body.capacity);
  if (body?.active !== undefined) {
    if (typeof body.active !== 'boolean') throw new HttpError(400, '"active" harus true atau false.');
    patch.active = body.active;
  }
  if (!Object.keys(patch).length) throw new HttpError(400, 'Tidak ada data yang diubah.');
  return patch;
}

export function parseRegisterInput(body) {
  return { name: cleanName(body?.name), room: cleanRoom(body?.room) };
}

// Admin dapat mengubah status, nama, dan kamar. Peran tidak pernah bisa diubah lewat API.
export function parseUserPatch(body) {
  const patch = {};
  if (body?.status !== undefined) {
    if (!['active', 'inactive'].includes(body.status)) throw new HttpError(400, 'Status harus "active" atau "inactive".');
    patch.status = body.status;
  }
  if (body?.name !== undefined) patch.name = cleanName(body.name);
  if (body?.room !== undefined) patch.room = cleanRoom(body.room);
  if (!Object.keys(patch).length) throw new HttpError(400, 'Tidak ada data yang diubah.');
  return patch;
}
