import { Router } from 'express';
import { HttpError } from '../errors.js';
import { photoLimiter } from '../middleware/rateLimit.js';
import { fetchPhoto } from '../photos/cloudinary.js';
import { verifyPhotoSignature } from '../photos/signedUrl.js';
import { store } from '../store/index.js';

export const photosRouter = Router();

// Meneruskan foto dari Cloudinary. Akses dijaga tanda tangan sementara yang hanya
// diberikan kepada penerima paket atau admin (lihat GET /api/packages/:id/photo).
photosRouter.get('/photos/:id', photoLimiter, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!verifyPhotoSignature(id, req.query.exp, req.query.sig)) {
      throw new HttpError(403, 'Tautan foto tidak valid atau sudah kedaluwarsa.');
    }

    const photo = await store.getPackagePhoto(id);
    if (!photo?.photoPath) throw new HttpError(404, 'Foto tidak ditemukan.');

    const { buffer, contentType } = await fetchPhoto(photo.photoPath);
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'private, max-age=600');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});
