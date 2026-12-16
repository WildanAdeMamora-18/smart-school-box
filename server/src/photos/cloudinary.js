// Penyimpanan foto paket di Cloudinary. Hanya server yang berbicara dengan Cloudinary;
// aplikasi dan web tidak pernah mengakses langsung. Konfigurasi dibaca dari CLOUDINARY_URL
// (format: cloudinary://<api_key>:<api_secret>@<cloud_name>).
import 'dotenv/config';
import { v2 as cloudinary } from 'cloudinary';
import { HttpError } from '../errors.js';

export const cloudinaryEnabled = Boolean(process.env.CLOUDINARY_URL);

const MAX_DOWNLOAD_BYTES = 5 * 1024 * 1024;

if (cloudinaryEnabled) cloudinary.config({ secure: true });

// Mengunggah sebagai aset "authenticated": tidak bisa dibuka tanpa URL bertanda tangan.
// Mengembalikan public_id, yang disimpan di Firestore sebagai photoPath.
export function uploadPhoto(buffer, packageId) {
  if (!cloudinaryEnabled) {
    throw new HttpError(503, 'Penyimpanan foto belum dikonfigurasi di server.');
  }
  return new Promise((resolve, reject) => {
    cloudinary.uploader
      .upload_stream(
        { folder: 'parcelbox/packages', public_id: packageId, type: 'authenticated', resource_type: 'image', overwrite: false },
        (err, result) => (err ? reject(err) : resolve(result.public_id)),
      )
      .end(buffer);
  });
}

// Mengambil foto dari Cloudinary dengan URL bertanda tangan (dipakai server untuk meneruskan ke klien).
export async function fetchPhoto(publicId) {
  if (!cloudinaryEnabled) throw new HttpError(503, 'Penyimpanan foto belum dikonfigurasi di server.');

  const url = cloudinary.url(publicId, { type: 'authenticated', sign_url: true, secure: true, resource_type: 'image' });
  const res = await fetch(url);
  if (!res.ok) throw new HttpError(502, 'Foto tidak dapat diambil saat ini.');

  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > MAX_DOWNLOAD_BYTES) throw new HttpError(502, 'Foto tidak dapat diambil saat ini.');
  return { buffer, contentType: res.headers.get('content-type') || 'image/jpeg' };
}
