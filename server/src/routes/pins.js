import { Router } from 'express';
import { config, isValidTtl } from '../config.js';
import { HttpError } from '../errors.js';
import { requireAdmin, requireResident, requireUser } from '../middleware/auth.js';
import { adminPinLimiter, pinSettingsLimiter, readLimiter, redeemLimiter } from '../middleware/rateLimit.js';
import { store } from '../store/index.js';
import { effectiveStatus, redeemPin, setMasterPin } from '../services/pinService.js';

export const pinsRouter = Router();

// Penghuni meminta PIN pengambilan paket (dipanggil dari aplikasi Flutter).
pinsRouter.post('/pins/redeem', requireResident, redeemLimiter, async (req, res, next) => {
  try {
    res.status(201).json(await redeemPin(req.user.uid, config.boxId));
  } catch (err) {
    next(err);
  }
});

// Status PIN terakhir penghuni (tanpa angka PIN): none | active | used | expired | revoked.
// Aplikasi juga bisa membaca dokumen pinStatus/{uid} langsung (real-time).
pinsRouter.get('/pins/status', requireResident, readLimiter, async (req, res, next) => {
  try {
    res.json(effectiveStatus(await store.getPinStatus(req.user.uid)));
  } catch (err) {
    next(err);
  }
});

// Admin mengatur PIN master. Body kosong = PIN acak yang dikembalikan sekali ini saja.
pinsRouter.post('/admin/master-pin', requireAdmin, adminPinLimiter, async (req, res, next) => {
  try {
    res.status(201).json(await setMasterPin(config.boxId, req.body?.pin));
  } catch (err) {
    next(err);
  }
});

// Durasi PIN yang berlaku beserta batasnya (agar slider di aplikasi mengikuti server).
pinsRouter.get('/pin-settings', requireUser, readLimiter, async (_req, res, next) => {
  try {
    const { ttlMinutes } = await store.getPinSettings();
    res.json({
      ttlMinutes: isValidTtl(ttlMinutes) ? ttlMinutes : config.pinTtl.defaultMinutes,
      minMinutes: config.pinTtl.minMinutes,
      maxMinutes: config.pinTtl.maxMinutes,
    });
  } catch (err) {
    next(err);
  }
});

// Admin mengatur durasi PIN penghuni (berlaku untuk PIN yang dibuat setelah ini).
pinsRouter.patch('/admin/pin-settings', requireAdmin, pinSettingsLimiter, async (req, res, next) => {
  try {
    const ttlMinutes = req.body?.ttlMinutes;
    if (!isValidTtl(ttlMinutes)) {
      throw new HttpError(400, `Durasi PIN harus antara ${config.pinTtl.minMinutes} dan ${config.pinTtl.maxMinutes} menit.`);
    }
    await store.setPinSettings({ ttlMinutes, updatedBy: req.user.uid });
    res.json({ ttlMinutes });
  } catch (err) {
    next(err);
  }
});
