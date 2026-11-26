// Penyimpanan produksi: Firestore + FCM lewat Firebase Admin SDK. Foto disimpan di Cloudinary.
import admin from 'firebase-admin';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { uploadPhoto } from '../photos/cloudinary.js';

const WAITING_WINDOW_MS = 2 * 60 * 60 * 1000;
let db;
let messaging;

function init() {
  if (db) return;
  admin.initializeApp({
    credential: admin.credential.applicationDefault(), // membaca GOOGLE_APPLICATION_CREDENTIALS
  });
  db = admin.firestore();
  messaging = admin.messaging();
}

const Timestamp = () => admin.firestore.Timestamp;
const label = (doc) => doc.get('label') || doc.get('name') || doc.id;
const asUser = (doc) => ({ id: doc.id, label: label(doc), fcmTokens: doc.get('fcmTokens') || [] });

export const firebaseStore = {
  mode: 'firebase',

  async verifyToken(token) {
    init();
    let decoded;
    try {
      decoded = await admin.auth().verifyIdToken(token);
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
      const decoded = await admin.auth().verifyIdToken(token);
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

  async createResidentProfile({ uid, name, room, label: displayLabel, email }) {
    init();
    try {
      await db.collection('users').doc(uid).create({
        name, room, label: displayLabel, email, role: 'resident', status: 'pending', fcmTokens: [],
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } catch (err) {
      if (err.code === 6) return { created: false, profile: await this.getUser(uid) }; // sudah ada
      throw err;
    }
    return { created: true, profile: { id: uid, name, room, label: displayLabel, role: 'resident', status: 'pending' } };
  },

  async updateResident(uid, patch) {
    init();
    const ref = db.collection('users').doc(uid);
    const before = await ref.get();
    if (!before.exists || before.get('role') !== 'resident') return null;
    await ref.update({ ...patch, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    const after = await ref.get();
    return {
      profile: {
        id: uid, name: after.get('name'), room: after.get('room'), label: label(after),
        role: 'resident', status: after.get('status'),
      },
      previousStatus: before.get('status'),
      fcmTokens: after.get('fcmTokens') || [],
    };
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
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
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
    const cutoff = Timestamp().fromMillis(Date.now() - WAITING_WINDOW_MS);
    const snap = await db.collection('packages')
      .where('boxId', '==', boxId)
      .where('status', '==', 'waiting')
      .where('createdAt', '>=', cutoff)
      .orderBy('createdAt', 'asc')
      .limit(1)
      .get();

    if (!snap.empty) {
      const doc = snap.docs[0];
      await doc.ref.update({ status: 'stored', storedAt: admin.firestore.FieldValue.serverTimestamp() });
      return { pkg: { id: doc.id, residentId: doc.get('residentId') }, matched: true };
    }
    const ref = db.collection('packages').doc();
    await ref.set({
      residentId: null, courier: null, trackingNumber: null, photoPath: null, boxId,
      status: 'stored', source: 'sensor',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      storedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return { pkg: { id: ref.id, residentId: null }, matched: false };
  },

  async markPickedForUser(userId, at) {
    init();
    const snap = await db.collection('packages').where('residentId', '==', userId).where('status', '==', 'stored').get();
    if (snap.empty) return 0;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.update(d.ref, { status: 'picked', pickedAt: Timestamp().fromMillis(at), pickedBy: userId }));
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
    await db.collection('pins').add({ ...pin, active: true, createdAt: admin.firestore.FieldValue.serverTimestamp() });
  },

  async _revoke(field, value, type, boxId) {
    init();
    const snap = await db.collection('pins')
      .where(field, '==', value).where('type', '==', type).where('boxId', '==', boxId).where('active', '==', true).get();
    const batch = db.batch();
    snap.docs.forEach((d) => batch.update(d.ref, { active: false, revokedAt: admin.firestore.FieldValue.serverTimestamp() }));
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
    if (pin.type === 'user') await doc.ref.update({ active: false, usedAt: admin.firestore.FieldValue.serverTimestamp() });
    return pin;
  },

  async addAccessLog(log) {
    init();
    const { id, at, syncedAt, ...rest } = log;
    try {
      await db.collection('accessLogs').doc(id).create({
        ...rest,
        at: Timestamp().fromMillis(at),
        syncedAt: Timestamp().fromMillis(syncedAt),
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
    await ref.set({ ttlMinutes, previousTtlMinutes, updatedBy, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    return { ttlMinutes, previousTtlMinutes };
  },

  async addBoxActivity({ boxId, type, actorLabel, at }) {
    init();
    await db.collection('boxActivity').add({ boxId, type, actorLabel, at: Timestamp().fromMillis(at) });
  },

  async setBoxStatus(boxId, online) {
    init();
    await db.collection('boxes').doc(boxId).set(
      { online, lastSeen: admin.firestore.FieldValue.serverTimestamp() },
      { merge: true },
    );
  },

  async notify(target, { title, body, data }) {
    init();
    const tokens = target.fcmTokens ?? [];
    if (!tokens.length) return;
    await messaging.sendEachForMulticast({ tokens, notification: { title, body }, data });
  },
};
