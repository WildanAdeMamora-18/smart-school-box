import { Router } from 'express';
import { HttpError } from '../errors.js';
import { requireAdmin, requireIdentity } from '../middleware/auth.js';
import { adminUserLimiter, readLimiter } from '../middleware/rateLimit.js';
import { store } from '../store/index.js';
import { normalizeRoom, parseRoomInput, parseRoomPatch, parseRoomRange } from '../validate.js';

export const roomsRouter = Router();

// Pilihan kamar untuk dropdown pendaftaran: hanya kamar aktif yang masih punya tempat.
// Daftar kosong berarti admin belum mengisi kamar (pendaftar boleh mengetik nomor kamar sendiri).
roomsRouter.get('/rooms', readLimiter, requireIdentity, async (req, res, next) => {
  try {
    if (!req.identity.emailVerified) throw new HttpError(403, 'Verifikasi email Anda terlebih dahulu.');
    res.json(await store.listAvailableRooms());
  } catch (err) {
    next(err);
  }
});

roomsRouter.post('/admin/rooms', requireAdmin, adminUserLimiter, async (req, res, next) => {
  try {
    const { number, capacity } = parseRoomInput(req.body);
    await store.createRooms([number], capacity, { strict: true });
    res.status(201).json({ number, capacity });
  } catch (err) {
    next(err);
  }
});

roomsRouter.post('/admin/rooms/range', requireAdmin, adminUserLimiter, async (req, res, next) => {
  try {
    const { numbers, capacity } = parseRoomRange(req.body);
    const result = await store.createRooms(numbers, capacity);
    res.status(201).json({ ...result, capacity });
  } catch (err) {
    next(err);
  }
});

roomsRouter.patch('/admin/rooms/:number', requireAdmin, adminUserLimiter, async (req, res, next) => {
  try {
    const number = normalizeRoom(req.params.number);
    const room = await store.updateRoom(number, parseRoomPatch(req.body));
    res.json({ number, capacity: room.capacity, occupants: room.occupants, active: room.active });
  } catch (err) {
    next(err);
  }
});
