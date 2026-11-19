import { COURIERS } from './config.js';
import { HttpError } from './errors.js';

const BOX_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const TRACKING_RE = /^[A-Za-z0-9\-_.]{4,40}$/;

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
  const trackingNumber = String(body.trackingNumber ?? '').trim();
  const boxId = String(body.boxId ?? '').trim() || defaultBoxId;

  if (!residentId || residentId.length > 128) throw new HttpError(400, 'Pilih nama penerima.');
  if (!COURIERS.includes(courier)) throw new HttpError(400, 'Pilih ekspedisi yang tersedia.');
  if (trackingNumber && !TRACKING_RE.test(trackingNumber)) {
    throw new HttpError(400, 'Format nomor resi tidak valid.');
  }
  if (!BOX_ID_RE.test(boxId)) throw new HttpError(400, 'ID kotak tidak valid.');

  let photo = null;
  if (file) {
    const kind = sniffImage(file.buffer);
    if (!kind) throw new HttpError(400, 'Foto harus berformat JPG, PNG, atau WebP.');
    photo = { buffer: file.buffer, ...kind };
  }

  return { residentId, courier, trackingNumber: trackingNumber || null, boxId, photo };
}

const NAME_RE = /^[\p{L}][\p{L} .'-]{1,59}$/u;
const ROOM_RE = /^[A-Za-z0-9-]{1,10}$/;

// "Rina Aulia" + "12" -> "Rina A. · Kamar 12" (nama belakang disingkat untuk dropdown publik)
export function makeLabel(name, room) {
  const parts = name.trim().split(/\s+/);
  const short = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
  return `${short} · Kamar ${room}`;
}

function cleanName(value) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!NAME_RE.test(name)) throw new HttpError(400, 'Nama harus 2–60 karakter huruf.');
  return name;
}

function cleanRoom(value) {
  const room = String(value ?? '').trim();
  if (!ROOM_RE.test(room)) throw new HttpError(400, 'Nomor kamar tidak valid.');
  return room;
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
