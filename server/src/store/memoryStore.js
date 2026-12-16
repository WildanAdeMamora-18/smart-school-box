// Penyimpanan demo di memori: dipakai saat service account Firebase belum tersedia.
// Data hilang saat server dimulai ulang.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from '../errors.js';
import { countsTowardRoom, isLenient, planRoomChanges } from '../services/roomRules.js';

export const uploadsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../uploads');

const seed = (id, name, room) => ({
  id, name, room, role: 'resident', status: 'active',
  label: `${name.split(' ')[0]} ${name.split(' ').at(-1)[0]}. · Kamar ${room}`,
  fcmTokens: [],
});

const users = [
  seed('demo-001', 'Rina Aulia', '01'),
  seed('demo-002', 'Dimas Pratama', '02'),
  seed('demo-003', 'Salsa Nuraini', '03'),
  seed('demo-004', 'Bagas Ramadhan', '04'),
  seed('demo-005', 'Nadia Fitri', '05'),
  seed('demo-006', 'Fikri Hakim', '06'),
  { id: 'demo-admin', name: 'Admin', label: 'Admin', room: null, role: 'admin', status: 'active', fcmTokens: [] },
];
const WAITING_WINDOW_MS = 2 * 60 * 60 * 1000;

let pinSettings = { ttlMinutes: 30, previousTtlMinutes: null, updatedBy: null, updatedAt: null };
const rooms = new Map(); // nomor -> {number, capacity, occupants, active, autoCreated}
const pinStatuses = new Map(); // userId -> {status, issuedAt, expiresAt, usedAt} (epoch ms)
const packages = [];
const pins = [];
const logs = new Map();
const boxes = new Map();
const lastOpens = new Map();

const isLive = (pin, now = Date.now()) => pin.active && (pin.expiresAt === null || pin.expiresAt > now);
const publicUser = ({ id, name, room, label, role, status }) => ({ id, name, room, label, role, status });
const countOccupants = (number) =>
  users.filter((u) => u.role === 'resident' && u.room === number && countsTowardRoom(u.status)).length;
const byNumber = (a, b) => a.number.localeCompare(b.number, 'en', { numeric: true });

function applyRoomOps(ops) {
  for (const { number, delta, create } of ops) {
    if (create) rooms.set(number, { number, capacity: create.capacity, occupants: 0, active: true, autoCreated: true });
    const room = rooms.get(number);
    room.occupants = Math.max(0, room.occupants + delta);
  }
}
const tokenId = (token) => (token.startsWith('demo:') ? token.slice(5) : '');

export const memoryStore = {
  mode: 'demo (memori)',

  // Token demo: "demo:<id>" (mis. demo:demo-001 atau demo:demo-admin).
  async verifyToken(token) {
    const user = users.find((u) => u.id === tokenId(token));
    if (!user) throw new HttpError(401, 'Token tidak valid.');
    if (user.status === 'pending') throw new HttpError(403, 'Akun menunggu persetujuan admin.');
    if (user.status !== 'active') throw new HttpError(403, 'Akun tidak aktif.');
    return { uid: user.id, role: user.role, label: user.label };
  },

  // Untuk pendaftaran: id demo baru (huruf kecil, angka, strip) diterima walau belum punya profil.
  async verifyIdentity(token) {
    const id = tokenId(token);
    if (!/^[a-z0-9-]{3,32}$/.test(id)) throw new HttpError(401, 'Token tidak valid.');
    return { uid: id, email: `${id}@demo.local`, emailVerified: true };
  },

  async listResidents() {
    return users.filter((u) => u.role === 'resident' && u.status === 'active').map((u) => ({ id: u.id, label: u.label }));
  },

  async getResident(id) {
    const user = users.find((u) => u.id === id && u.role === 'resident' && u.status === 'active');
    return user ? { id: user.id, label: user.label, fcmTokens: user.fcmTokens } : null;
  },

  async getUser(id) {
    const user = users.find((u) => u.id === id);
    return user ? publicUser(user) : null;
  },

  async createResidentProfile({ uid, name, room, label }) {
    const existing = users.find((u) => u.id === uid);
    if (existing) return { created: false, profile: publicUser(existing) };
    applyRoomOps(planRoomChanges({
      oldCounted: false, newCounted: true, newRoom: room,
      getRoom: (n) => rooms.get(n), lenient: isLenient([...rooms.values()]), requireActive: true,
    }));
    const user = { id: uid, name, room, label, role: 'resident', status: 'pending', fcmTokens: [] };
    users.push(user);
    return { created: true, profile: publicUser(user) };
  },

  // Hanya penghuni; admin dikelola manual. Mengembalikan null bila tidak ditemukan.
  async updateResident(uid, patch) {
    const user = users.find((u) => u.id === uid && u.role === 'resident');
    if (!user) return null;
    const before = user.status;
    applyRoomOps(planRoomChanges({
      oldCounted: countsTowardRoom(user.status), oldRoom: user.room,
      newCounted: countsTowardRoom(patch.status ?? user.status), newRoom: patch.room ?? user.room,
      getRoom: (n) => rooms.get(n), lenient: isLenient([...rooms.values()]),
      requireActive: patch.room !== undefined && patch.room !== user.room,
    }));
    Object.assign(user, patch);
    return { profile: publicUser(user), previousStatus: before, fcmTokens: user.fcmTokens };
  },

  // --- Kamar ---
  async listAvailableRooms() {
    return [...rooms.values()]
      .filter((r) => r.active && r.occupants < r.capacity)
      .sort(byNumber)
      .map(({ number, capacity, occupants }) => ({ number, capacity, occupants }));
  },

  async listRooms() {
    return [...rooms.values()].sort(byNumber).map((r) => ({ ...r }));
  },

  async createRooms(numbers, capacity, { strict = false } = {}) {
    const created = [];
    const skipped = [];
    for (const number of numbers) {
      if (rooms.has(number)) {
        if (strict) throw new HttpError(409, `Kamar ${number} sudah ada.`);
        skipped.push(number);
        continue;
      }
      rooms.set(number, { number, capacity, occupants: countOccupants(number), active: true, autoCreated: false });
      created.push(number);
    }
    return { created, skipped };
  },

  async updateRoom(number, patch) {
    const room = rooms.get(number);
    if (!room) throw new HttpError(404, `Kamar ${number} tidak ditemukan.`);
    if (patch.capacity !== undefined && patch.capacity < room.occupants) {
      throw new HttpError(400, `Kapasitas tidak boleh kurang dari jumlah penghuni saat ini (${room.occupants}).`);
    }
    Object.assign(room, patch);
    return { ...room };
  },

  // Hanya untuk tes otomatis: salinan keadaan internal.
  snapshotForTests() {
    return {
      users: users.map((u) => ({ ...u })),
      packages: packages.map((p) => ({ ...p })),
      pins: pins.map((p) => ({ ...p })),
      rooms: [...rooms.values()].map((r) => ({ ...r })),
    };
  },

  async listAdmins() {
    return users.filter((u) => u.role === 'admin' && u.status !== 'inactive');
  },

  async createPackage({ residentId, courier, trackingNumber, boxId, photo }) {
    if (trackingNumber && packages.some((p) => p.trackingNumber === trackingNumber)) {
      throw new HttpError(409, 'Nomor resi sudah terdaftar.');
    }

    const id = crypto.randomUUID();
    let photoUrl = null;
    if (photo) {
      await fs.mkdir(uploadsDir, { recursive: true });
      const file = `${id}.${photo.ext}`;
      await fs.writeFile(path.join(uploadsDir, file), photo.buffer);
      photoUrl = `/uploads/${file}`;
    }

    const pkg = {
      id,
      residentId,
      courier,
      trackingNumber,
      photoUrl,
      boxId,
      status: 'waiting',
      source: 'courier',
      createdAt: new Date().toISOString(),
    };
    packages.push(pkg);
    return pkg;
  },

  async getPackagePhoto(id) {
    const p = packages.find((x) => x.id === id);
    return p ? { residentId: p.residentId, url: p.photoUrl } : null;
  },

  // Paket "waiting" tertua (maks. 2 jam) dianggap sudah masuk; kalau tidak ada, dibuat catatan dari sensor.
  async markNextWaitingStored(boxId) {
    const cutoff = Date.now() - WAITING_WINDOW_MS;
    const next = packages
      .filter((p) => p.boxId === boxId && p.status === 'waiting' && Date.parse(p.createdAt) >= cutoff)
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];

    if (next) {
      next.status = 'stored';
      next.storedAt = new Date().toISOString();
      return { pkg: next, matched: true };
    }
    const pkg = {
      id: crypto.randomUUID(), residentId: null, courier: null, trackingNumber: null, photoUrl: null,
      boxId, status: 'stored', source: 'sensor', createdAt: new Date().toISOString(), storedAt: new Date().toISOString(),
    };
    packages.push(pkg);
    return { pkg, matched: false };
  },

  // Paket milik pembuka dan teman sekamarnya ikut ditandai diambil (satu kamar boleh beberapa penghuni).
  async markPickedForUser(userId, at) {
    const opener = users.find((u) => u.id === userId);
    const ids = new Set(
      users.filter((u) => u.role === 'resident' && opener?.room && u.room === opener.room).map((u) => u.id),
    );
    ids.add(userId);
    let count = 0;
    for (const p of packages) {
      if (ids.has(p.residentId) && p.status === 'stored') {
        Object.assign(p, { status: 'picked', pickedAt: new Date(at).toISOString(), pickedBy: userId });
        count += 1;
      }
    }
    return count;
  },

  async listActiveResidents() {
    return users.filter((u) => u.role === 'resident' && u.status === 'active');
  },

  async listActivePins(boxId) {
    return pins.filter((p) => p.boxId === boxId && isLive(p)).map((p) => ({ ...p }));
  },

  async savePin(pin) {
    pins.push({ ...pin, active: true, createdAt: Date.now() });
  },

  async revokeUserPins(userId, boxId) {
    const revoked = pins.filter((p) => p.type === 'user' && p.userId === userId && p.boxId === boxId && p.active);
    revoked.forEach((p) => { p.active = false; });
    return revoked.map((p) => p.hash);
  },

  async revokeMasterPins(boxId) {
    const revoked = pins.filter((p) => p.type === 'master' && p.boxId === boxId && p.active);
    revoked.forEach((p) => { p.active = false; });
    return revoked.map((p) => p.hash);
  },

  // PIN penghuni sekali pakai; PIN master tetap aktif sampai diganti.
  async markPinUsed(hash, boxId) {
    const pin = pins.find((p) => p.hash === hash && p.boxId === boxId && isLive(p));
    if (!pin) return null;
    if (pin.type === 'user') {
      pin.active = false;
      pin.usedAt = Date.now();
    }
    return { ...pin };
  },

  // Status PIN penghuni (tanpa angka PIN): active | used | revoked. Kedaluwarsa dihitung dari expiresAt.
  async setPinStatus(userId, fields) {
    pinStatuses.set(userId, { ...(pinStatuses.get(userId) ?? {}), ...fields });
  },

  async getPinStatus(userId) {
    const s = pinStatuses.get(userId);
    return s ? { ...s } : null;
  },

  // Hanya PIN yang sedang aktif dan sama dengan yang dipakai di kotak yang menjadi "used".
  async markPinStatusUsed(userId, expiresAt, at) {
    const s = pinStatuses.get(userId);
    if (!s || s.status !== 'active' || s.expiresAt !== expiresAt) return false;
    Object.assign(s, { status: 'used', usedAt: at });
    return true;
  },

  async revokePinStatus(userId) {
    const s = pinStatuses.get(userId);
    if (s?.status === 'active') s.status = 'revoked';
  },

  async addAccessLog(log) {
    if (logs.has(log.id)) return false;
    logs.set(log.id, log);
    console.log(`[log] ${log.type}${log.userId ? ` oleh ${log.userId}` : ''}`);
    return true;
  },

  async getPinSettings() {
    return { ...pinSettings };
  },

  async setPinSettings({ ttlMinutes, updatedBy }) {
    pinSettings = { ttlMinutes, previousTtlMinutes: pinSettings.ttlMinutes, updatedBy, updatedAt: Date.now() };
    return { ...pinSettings };
  },

  async addBoxActivity({ boxId, type, actorLabel, at }) {
    console.log(`[aktivitas] ${actorLabel} → ${type} (${boxId}, ${new Date(at).toISOString()})`);
  },

  // Pembukaan terakhir per kotak; dipasangkan dengan event door_closed berikutnya.
  async setLastOpen(boxId, open) {
    lastOpens.set(boxId, { ...open });
  },
  async getLastOpen(boxId) {
    const v = lastOpens.get(boxId);
    return v ? { ...v } : null;
  },
  async clearLastOpen(boxId) {
    lastOpens.delete(boxId);
  },
  // Paket tanpa penerima (tercatat sensor saja) ikut diambil saat kotak kosong setelah pintu ditutup.
  async markUnassignedPicked(boxId, userId, at) {
    let count = 0;
    for (const p of packages) {
      if (p.boxId === boxId && p.residentId === null && p.status === 'stored') {
        Object.assign(p, { status: 'picked', pickedAt: new Date(at).toISOString(), pickedBy: userId });
        count += 1;
      }
    }
    return count;
  },

  async setBoxStatus(boxId, online) {
    boxes.set(boxId, { online, lastSeen: Date.now() });
  },

  async notify(target, { title, body }) {
    console.log(`[notif demo] ${target.label}: ${title} — ${body}`);
  },
};
