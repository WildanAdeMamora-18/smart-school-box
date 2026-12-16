// Penyimpanan produksi: Firestore + FCM lewat Firebase Admin SDK. Foto disimpan di Cloudinary.
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { uploadPhoto } from '../photos/cloudinary.js';
import { countsTowardRoom, planRoomChanges } from '../services/roomRules.js';

const WAITING_WINDOW_MS = 2 * 60 * 60 * 1000;
let db;
let messaging;

function init() {
  if (db) return;
  initializeApp({
    credential: applicationDefault(), // membaca GOOGLE_APPLICATION_CREDENTIALS
  });
  db = getFirestore();
  messaging = getMessaging();
}

const label = (doc) => doc.get('label') || doc.get('name') || doc.id;
const roomRef = (number) => db.collection('rooms').doc(number);
const byNumber = (a, b) => a.number.localeCompare(b.number, 'en', { numeric: true });

// Menulis hasil planRoomChanges di dalam transaksi (semua pembacaan harus sudah selesai).
function writeRoomOps(tx, ops) {
  for (const { number, delta, create } of ops) {
    if (create) {
      tx.set(roomRef(number), {
        number, capacity: create.capacity, occupants: delta, active: true, autoCreated: true,
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
    } else {
      tx.update(roomRef(number), { occupants: FieldValue.increment(delta), updatedAt: FieldValue.serverTimestamp() });
    }
  }
}

// Mode longgar bila admin belum membuat satu pun kamar (lihat roomRules.isLenient).
async function readLenient(tx) {
  const adminMade = await tx.get(db.collection('rooms').where('autoCreated', '==', false).limit(1));
  return adminMade.empty;
}

const asUser = (doc) => ({ id: doc.id, label: label(doc), fcmTokens: doc.get('fcmTokens') || [] });

export const firebaseStore = {
  mode: 'firebase',

  async verifyToken(token) {
    init();
    let decoded;
    try {
      decoded = await getAuth().verifyIdToken(token);
    } catch {
      throw new HttpError(401, 'Token tidak valid atau kedaluwarsa.');
    }
    const doc = await db.collection('users').doc(decoded.uid).get();
    if (!doc.exists) throw new HttpError(403, 'Profil belum terdaftar.');
    const status = doc.get('status');
    const role = doc.get('role');
    if (role === 'resident' && status === 'pending') throw new HttpError(403, 'Akun menunggu persetujuan admin.');
    if ((role === 'resident' && status !== 'active') || (role === 'admin' && status === 'inactive')) {
      throw new HttpError(403, 'Akun tidak aktif.');
    }
    return { uid: decoded.uid, role: doc.get('role'), label: label(doc) };
  },

  async listResidents() {
    init();
    const snap = await db.collection('users').where('role', '==', 'resident').where('status', '==', 'active').get();
    return snap.docs
      .map((d) => ({ id: d.id, label: label(d) }))
      .sort((a, b) => a.label.localeCompare(b.label, 'id'));
  },

  async getResident(id) {
    init();
    const doc = await db.collection('users').doc(id).get();
    if (!doc.exists || doc.get('role') !== 'resident' || doc.get('status') !== 'active') return null;
    return asUser(doc);
  },

  async listAdmins() {
    init();
    const snap = await db.collection('users').where('role', '==', 'admin').get();
    return snap.docs.filter((d) => d.get('status') !== 'inactive').map(asUser);
  },

  // Hanya memastikan token valid; akun belum tentu punya profil (untuk pendaftaran).
  async verifyIdentity(token) {
    init();
    try {
      const decoded = await getAuth().verifyIdToken(token);
      return { uid: decoded.uid, email: decoded.email ?? null, emailVerified: decoded.email_verified === true };
    } catch {
      throw new HttpError(401, 'Token tidak valid atau kedaluwarsa.');
    }
  },

  async getUser(id) {
    init();
    const doc = await db.collection('users').doc(id).get();
    if (!doc.exists) return null;
    return {
      id: doc.id, name: doc.get('name'), room: doc.get('room'), label: label(doc),
      role: doc.get('role'), status: doc.get('status'),
    };
  },

  // Pendaftaran + klaim slot kamar dalam satu transaksi (dua orang tidak bisa merebut slot terakhir).
  async createResidentProfile({ uid, name, room, label: displayLabel, email }) {
    init();
    const userRef = db.collection('users').doc(uid);
    const created = await db.runTransaction(async (tx) => {
      if ((await tx.get(userRef)).exists) return false; // sudah ada: aman dipanggil ulang

      const roomSnap = await tx.get(roomRef(room));
      const lenient = roomSnap.exists ? false : await readLenient(tx);
      const ops = planRoomChanges({
        oldCounted: false, newCounted: true, newRoom: room,
        getRoom: () => (roomSnap.exists ? roomSnap.data() : undefined), lenient, requireActive: true,
      });
      writeRoomOps(tx, ops);
      tx.create(userRef, {
        name, room, label: displayLabel, email, role: 'resident', status: 'pending', fcmTokens: [],
        createdAt: FieldValue.serverTimestamp(),
      });
      return true;
    });
    if (!created) return { created: false, profile: await this.getUser(uid) };
    return { created: true, profile: { id: uid, name, room, label: displayLabel, role: 'resident', status: 'pending' } };
  },

  // Perubahan status/kamar menjaga hitungan penghuni kamar dalam satu transaksi.
  async updateResident(uid, patch) {
    init();
    const ref = db.collection('users').doc(uid);
    return db.runTransaction(async (tx) => {
      const before = await tx.get(ref);
      if (!before.exists || before.get('role') !== 'resident') return null;

      const oldRoom = before.get('room');
      const newRoom = patch.room ?? oldRoom;
      const newStatus = patch.status ?? before.get('status');

      let ops = [];
      if (patch.status !== undefined || patch.room !== undefined) {
        const known = new Map();
        for (const number of new Set([oldRoom, newRoom])) {
          if (!number) continue;
          const snap = await tx.get(roomRef(number));
          if (snap.exists) known.set(number, snap.data());
        }
        const lenient = known.has(newRoom) ? false : await readLenient(tx);
        ops = planRoomChanges({
          oldCounted: countsTowardRoom(before.get('status')), oldRoom,
          newCounted: countsTowardRoom(newStatus), newRoom,
          getRoom: (n) => known.get(n), lenient, requireActive: newRoom !== oldRoom,
        });
      }

      writeRoomOps(tx, ops);
      tx.update(ref, { ...patch, updatedAt: FieldValue.serverTimestamp() });
      return {
        profile: {
          id: uid, name: patch.name ?? before.get('name'), room: newRoom,
          label: patch.label ?? label(before), role: 'resident', status: newStatus,
        },
        previousStatus: before.get('status'),
        fcmTokens: before.get('fcmTokens') || [],
      };
    });
  },

  // --- Kamar ---
  async listAvailableRooms() {
    init();
    const snap = await db.collection('rooms').where('active', '==', true).get();
    return snap.docs
      .map((d) => d.data())
      .filter((r) => r.occupants < r.capacity)
      .map(({ number, capacity, occupants }) => ({ number, capacity, occupants }))
      .sort(byNumber);
  },

  async createRooms(numbers, capacity, { strict = false } = {}) {
    init();
    const refs = numbers.map(roomRef);
    const existing = new Set((await db.getAll(...refs)).filter((s) => s.exists).map((s) => s.id));
    if (strict && existing.size) throw new HttpError(409, `Kamar ${[...existing][0]} sudah ada.`);

    // Isi awal hitungan dari penghuni yang sudah memakai nomor itu (kamar dibuat setelah penghuni mendaftar).
    const residents = await db.collection('users').where('role', '==', 'resident').get();
    const counts = new Map();
    residents.docs.forEach((d) => {
      if (countsTowardRoom(d.get('status'))) counts.set(d.get('room'), (counts.get(d.get('room')) ?? 0) + 1);
    });

    const created = [];
    const skipped = [];
    const batch = db.batch();
    numbers.forEach((number) => {
      if (existing.has(number)) { skipped.push(number); return; }
      batch.set(roomRef(number), {
        number, capacity, occupants: counts.get(number) ?? 0, active: true, autoCreated: false,
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
      created.push(number);
    });
    if (created.length) await batch.commit();
    return { created, skipped };
  },

  async updateRoom(number, patch) {
    init();
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef(number));
      if (!snap.exists) throw new HttpError(404, `Kamar ${number} tidak ditemukan.`);
      if (patch.capacity !== undefined && patch.capacity < snap.get('occupants')) {
        throw new HttpError(400, `Kapasitas tidak boleh kurang dari jumlah penghuni saat ini (${snap.get('occupants')}).`);
      }
      tx.update(snap.ref, { ...patch, updatedAt: FieldValue.serverTimestamp() });
      return { ...snap.data(), ...patch };
    });
  },

  async createPackage({ residentId, courier, trackingNumber, boxId, photo }) {
    init();
    if (trackingNumber) {
      const dup = await db.collection('packages').where('trackingNumber', '==', trackingNumber).limit(1).get();
      if (!dup.empty) throw new HttpError(409, 'Nomor resi sudah terdaftar.');
    }

    const ref = db.collection('packages').doc();
    let photoPath = null;
    if (photo) {
      photoPath = await uploadPhoto(photo.buffer, ref.id); // public_id Cloudinary
    }

    const data = {
      residentId,
      courier,
      trackingNumber,
      photoPath,
      boxId,
      status: 'waiting',
      source: 'courier',
      createdAt: FieldValue.serverTimestamp(),
    };
    await ref.set(data);
    return { id: ref.id, ...data, createdAt: new Date().toISOString() };
  },

  // Penanda foto (public_id Cloudinary). URL sementara dibuat oleh route; pemeriksaan pemilik juga di sana.
  async getPackagePhoto(id) {
    init();
    const doc = await db.collection('packages').doc(id).get();
    if (!doc.exists) return null;
    return { residentId: doc.get('residentId'), photoPath: doc.get('photoPath') ?? null };
  },

  // Paket "waiting" tertua (maks. 2 jam) dianggap sudah masuk; kalau tidak ada, dibuat catatan dari sensor.
  async markNextWaitingStored(boxId) {
    init();
    const cutoff = Timestamp.fromMillis(Date.now() - WAITING_WINDOW_MS);
    const snap = await db.collection('packages')
      .where('boxId', '==', boxId)
      .where('status', '==', 'waiting')
      .where('createdAt', '>=', cutoff)
      .orderBy('createdAt', 'asc')
      .limit(1)
      .get();

    if (!snap.empty) {
      const doc = snap.docs[0];
      await doc.ref.update({ status: 'stored', storedAt: FieldValue.serverTimestamp() });
      return { pkg: { id: doc.id, residentId: doc.get('residentId') }, matched: true };
    }
    const ref = db.collection('packages').doc();
    await ref.set({
      residentId: null, courier: null, trackingNumber: null, photoPath: null, boxId,
      status: 'stored', source: 'sensor',
      createdAt: FieldValue.serverTimestamp(),
      storedAt: FieldValue.serverTimestamp(),
    });
    return { pkg: { id: ref.id, residentId: null }, matched: false };
  },

  // Paket milik pembuka dan teman sekamarnya ikut ditandai diambil (satu kamar boleh beberapa penghuni).
  async markPickedForUser(userId, at) {
    init();
    const ids = new Set([userId]);
    const opener = await db.collection('users').doc(userId).get();
    const room = opener.exists ? opener.get('room') : null;
    if (room) {
      const mates = await db.collection('users').where('room', '==', room).get();
      mates.docs.filter((d) => d.get('role') === 'resident').forEach((d) => ids.add(d.id));
    }
    const snap = await db.collection('packages').where('residentId', 'in', [...ids]).where('status', '==', 'stored').get();
    if (snap.empty) return 0;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.update(d.ref, { status: 'picked', pickedAt: Timestamp.fromMillis(at), pickedBy: userId }));
    await batch.commit();
    return snap.size;
  },

  async listActiveResidents() {
    init();
    const snap = await db.collection('users').where('role', '==', 'resident').where('status', '==', 'active').get();
    return snap.docs.map(asUser);
  },

  async listActivePins(boxId) {
    init();
    const now = Date.now();
    const snap = await db.collection('pins').where('boxId', '==', boxId).where('active', '==', true).get();
    return snap.docs
      .map((d) => d.data())
      .filter((p) => p.expiresAt === null || p.expiresAt > now);
  },

  async savePin(pin) {
    init();
    await db.collection('pins').add({ ...pin, active: true, createdAt: FieldValue.serverTimestamp() });
  },

  async _revoke(field, value, type, boxId) {
    init();
    const snap = await db.collection('pins')
      .where(field, '==', value).where('type', '==', type).where('boxId', '==', boxId).where('active', '==', true).get();
    const batch = db.batch();
    snap.docs.forEach((d) => batch.update(d.ref, { active: false, revokedAt: FieldValue.serverTimestamp() }));
    await batch.commit();
    return snap.docs.map((d) => d.get('hash'));
  },

  revokeUserPins(userId, boxId) {
    return this._revoke('userId', userId, 'user', boxId);
  },

  revokeMasterPins(boxId) {
    return this._revoke('userId', null, 'master', boxId);
  },

  // PIN penghuni sekali pakai; PIN master tetap aktif sampai diganti.
  async markPinUsed(hash, boxId) {
    init();
    const snap = await db.collection('pins')
      .where('hash', '==', hash).where('boxId', '==', boxId).where('active', '==', true).limit(1).get();
    if (snap.empty) return null;
    const doc = snap.docs[0];
    const pin = doc.data();
    if (pin.expiresAt !== null && pin.expiresAt <= Date.now()) return null;
    if (pin.type === 'user') await doc.ref.update({ active: false, usedAt: FieldValue.serverTimestamp() });
    return pin;
  },

  async addAccessLog(log) {
    init();
    const { id, at, syncedAt, ...rest } = log;
    try {
      await db.collection('accessLogs').doc(id).create({
        ...rest,
        at: Timestamp.fromMillis(at),
        syncedAt: Timestamp.fromMillis(syncedAt),
      });
      return true;
    } catch (err) {
      if (err.code === 6) return false; // ALREADY_EXISTS: event yang sama sudah tercatat
      throw err;
    }
  },

  // Aktivitas pembukaan kotak yang boleh dibaca semua penghuni aktif: hanya label pembuka dan waktu.
  // Dokumen settings/pin (hanya server yang menulis). Jejak audit ringan: siapa, kapan, nilai sebelumnya.
  async getPinSettings() {
    init();
    const doc = await db.collection('settings').doc('pin').get();
    return { ttlMinutes: doc.exists ? doc.get('ttlMinutes') : config.pinTtl.defaultMinutes };
  },

  async setPinSettings({ ttlMinutes, updatedBy }) {
    init();
    const ref = db.collection('settings').doc('pin');
    const before = await ref.get();
    const previousTtlMinutes = before.exists ? before.get('ttlMinutes') : config.pinTtl.defaultMinutes;
    await ref.set({ ttlMinutes, previousTtlMinutes, updatedBy, updatedAt: FieldValue.serverTimestamp() });
    return { ttlMinutes, previousTtlMinutes };
  },

  async addBoxActivity({ boxId, type, actorLabel, at }) {
    init();
    await db.collection('boxActivity').add({ boxId, type, actorLabel, at: Timestamp.fromMillis(at) });
  },

  // Status PIN penghuni (tanpa angka PIN) di pinStatus/{uid}: dibaca pemiliknya lewat aturan Firestore.
  async setPinStatus(userId, fields) {
    init();
    const toTs = (v) => (typeof v === 'number' ? Timestamp.fromMillis(v) : null);
    const data = { updatedAt: FieldValue.serverTimestamp() };
    if (fields.status !== undefined) data.status = fields.status;
    for (const key of ['issuedAt', 'expiresAt', 'usedAt']) if (key in fields) data[key] = toTs(fields[key]);
    await db.collection('pinStatus').doc(userId).set(data, { merge: true });
  },

  async getPinStatus(userId) {
    init();
    const doc = await db.collection('pinStatus').doc(userId).get();
    if (!doc.exists) return null;
    const ms = (key) => doc.get(key)?.toMillis() ?? null;
    return { status: doc.get('status'), issuedAt: ms('issuedAt'), expiresAt: ms('expiresAt'), usedAt: ms('usedAt') };
  },

  async markPinStatusUsed(userId, expiresAt, at) {
    init();
    const ref = db.collection('pinStatus').doc(userId);
    return db.runTransaction(async (tx) => {
      const doc = await tx.get(ref);
      if (!doc.exists || doc.get('status') !== 'active' || doc.get('expiresAt')?.toMillis() !== expiresAt) return false;
      tx.update(ref, { status: 'used', usedAt: Timestamp.fromMillis(at), updatedAt: FieldValue.serverTimestamp() });
      return true;
    });
  },

  async revokePinStatus(userId) {
    init();
    const ref = db.collection('pinStatus').doc(userId);
    await db.runTransaction(async (tx) => {
      const doc = await tx.get(ref);
      if (doc.exists && doc.get('status') === 'active') {
        tx.update(ref, { status: 'revoked', updatedAt: FieldValue.serverTimestamp() });
      }
    });
  },

  // Pembukaan terakhir per kotak, disimpan di boxState/{boxId} (koleksi khusus server, tidak terbaca klien).
  async setLastOpen(boxId, open) {
    init();
    await db.collection('boxState').doc(boxId).set({ lastOpen: open }, { merge: true });
  },
  async getLastOpen(boxId) {
    init();
    const doc = await db.collection('boxState').doc(boxId).get();
    return doc.exists ? doc.get('lastOpen') ?? null : null;
  },
  async clearLastOpen(boxId) {
    init();
    await db.collection('boxState').doc(boxId).set({ lastOpen: null }, { merge: true });
  },
  // Paket tanpa penerima (tercatat sensor saja) ikut diambil saat kotak kosong setelah pintu ditutup.
  async markUnassignedPicked(boxId, userId, at) {
    init();
    const snap = await db.collection('packages')
      .where('residentId', '==', null).where('boxId', '==', boxId).where('status', '==', 'stored').get();
    if (snap.empty) return 0;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.update(d.ref, { status: 'picked', pickedAt: Timestamp.fromMillis(at), pickedBy: userId }));
    await batch.commit();
    return snap.size;
  },

  async setBoxStatus(boxId, online) {
    init();
    await db.collection('boxes').doc(boxId).set(
      { online, lastSeen: FieldValue.serverTimestamp() },
      { merge: true },
    );
  },

  async notify(target, { title, body, data }) {
    init();
    const tokens = target.fcmTokens ?? [];
    if (!tokens.length) {
      console.warn(`[fcm] "${title}" tidak dikirim ke ${target.label}: belum punya token notifikasi`);
      return;
    }
    // Prioritas tinggi: tanpa ini Android (mode Doze) bisa menahan pesan sampai beberapa menit.
    // Nilai data FCM harus string.
    const strData = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [k, String(v)]));
    const res = await messaging.sendEachForMulticast({
      tokens,
      notification: { title, body },
      data: strData,
      android: { priority: 'high', ttl: 60 * 60 * 1000 },
    });
    // Token yang sudah tidak valid (aplikasi dihapus / instal ulang) dibuang agar tidak menumpuk.
    const dead = [];
    res.responses.forEach((r, i) => {
      if (r.success) return;
      const code = r.error?.code ?? '';
      if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') dead.push(tokens[i]);
      else console.warn(`[fcm] gagal ke ${target.label}: ${code || r.error?.message}`);
    });
    if (dead.length && target.id) {
      await db.collection('users').doc(target.id).update({ fcmTokens: FieldValue.arrayRemove(...dead) }).catch(() => {});
    }
    console.log(`[fcm] "${title}" -> ${target.label}: ${res.successCount}/${tokens.length} terkirim${dead.length ? `, ${dead.length} token mati dibuang` : ''}`);
  },
};
