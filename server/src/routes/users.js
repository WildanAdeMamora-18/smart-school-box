import { Router } from 'express';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { requireAdmin, requireIdentity } from '../middleware/auth.js';
import { adminUserLimiter, registerLimiter } from '../middleware/rateLimit.js';
import { mqtt } from '../mqtt/client.js';
import { store } from '../store/index.js';
import { makeLabel, parseRegisterInput, parseUserPatch } from '../validate.js';

export const usersRouter = Router();

// Notifikasi tidak boleh menggagalkan permintaan utama.
const notifySafely = (target, message) =>
  store.notify(target, message).catch((err) => console.error('Notifikasi gagal:', err.message));

// Penghuni baru mendaftar dari aplikasi. Peran dan status ditentukan server, bukan klien.
usersRouter.post('/users/register', registerLimiter, requireIdentity, async (req, res, next) => {
  try {
    const { name, room } = parseRegisterInput(req.body);
    if (!req.identity.emailVerified) throw new HttpError(403, 'Verifikasi email Anda terlebih dahulu.');

    const { created, profile } = await store.createResidentProfile({
      uid: req.identity.uid,
      name,
      room,
      label: makeLabel(name, room),
      email: req.identity.email,
    });

    if (created) {
      const admins = await store.listAdmins();
      admins.forEach((admin) =>
        notifySafely(admin, { title: 'Pendaftaran baru', body: `${profile.label} menunggu persetujuan.` }),
      );
    }

    // 201 = profil baru dibuat, 200 = profil sudah ada (aman dipanggil ulang)
    res.status(created ? 201 : 200).json({ id: profile.id, status: profile.status, label: profile.label });
  } catch (err) {
    next(err);
  }
});

const STATUS_MESSAGES = {
  'pending>active': 'Akun Anda sudah aktif. Anda bisa meminta PIN.',
  'pending>inactive': 'Pendaftaran Anda belum dapat disetujui.',
  'active>inactive': 'Akun Anda dinonaktifkan.',
  'inactive>active': 'Akun Anda diaktifkan kembali.',
};

// Admin menyetujui, menolak, atau menonaktifkan penghuni, serta mengubah nama/kamar.
usersRouter.patch('/admin/users/:uid', requireAdmin, adminUserLimiter, async (req, res, next) => {
  try {
    const patch = parseUserPatch(req.body);
    const { uid } = req.params;

    // Hanya penghuni; akun admin dikelola manual sehingga tidak ada jalur eskalasi lewat API.
    const current = await store.getUser(uid);
    if (!current || current.role !== 'resident') throw new HttpError(404, 'Penghuni tidak ditemukan.');

    if (patch.name || patch.room) {
      patch.label = makeLabel(patch.name ?? current.name, patch.room ?? current.room);
    }

    const result = await store.updateResident(uid, patch);

    // Penghuni nonaktif tidak boleh masih bisa membuka kotak dengan PIN yang sudah terbit.
    if (patch.status === 'inactive') {
      const revoked = await store.revokeUserPins(uid, config.boxId);
      revoked.forEach((hash) => mqtt.publish(config.boxId, 'pin/revoke', { hash }));
      await store.revokePinStatus(uid);
    }

    const message = STATUS_MESSAGES[`${result.previousStatus}>${result.profile.status}`];
    if (message) {
      notifySafely({ label: result.profile.label, fcmTokens: result.fcmTokens }, { title: 'Status akun', body: message });
    }

    res.json(result.profile);
  } catch (err) {
    next(err);
  }
});
