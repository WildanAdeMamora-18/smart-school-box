// URL foto sementara yang ditandatangani server (HMAC). Masa berlaku 15 menit, sehingga
// akses foto tetap kedaluwarsa walau penyimpanan di Cloudinary tidak mendukung URL kedaluwarsa.
import crypto from 'node:crypto';
import { config } from '../config.js';

export const PHOTO_URL_TTL_SEC = 15 * 60;

// Kunci turunan agar tidak memakai rahasia PIN secara langsung.
const key = crypto.createHmac('sha256', config.pinSecret).update('photo-url-v1').digest();
const sign = (id, exp) => crypto.createHmac('sha256', key).update(`${id}.${exp}`).digest('hex');

// Jalur relatif terhadap base URL API, mis. /api/photos/<id>?exp=...&sig=...
export function signedPhotoPath(id, ttlSec = PHOTO_URL_TTL_SEC) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  return `/api/photos/${encodeURIComponent(id)}?exp=${exp}&sig=${sign(id, exp)}`;
}

export function verifyPhotoSignature(id, exp, sig, nowSec = Math.floor(Date.now() / 1000)) {
  const expiresAt = Number(exp);
  if (!Number.isInteger(expiresAt) || expiresAt < nowSec) return false;

  const expected = Buffer.from(sign(id, expiresAt), 'hex');
  const given = Buffer.from(String(sig ?? ''), 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
