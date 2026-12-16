import 'dotenv/config';
import fs from 'node:fs';

const credPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
const useFirebase = Boolean(credPath && fs.existsSync(credPath));

// Rahasia HMAC untuk hash PIN. Nilai yang sama harus ada di firmware ESP32.
let pinSecret = process.env.PIN_HMAC_SECRET;
if (!pinSecret) {
  if (useFirebase) {
    console.error('PIN_HMAC_SECRET wajib diisi saat mode Firebase aktif.');
    process.exit(1);
  }
  pinSecret = 'dev-only-insecure-secret';
  console.warn('[config] PIN_HMAC_SECRET kosong — memakai rahasia demo (tidak aman).');
}

// URL placeholder (mis. "mqtts://xxxx.example.com") dianggap belum dikonfigurasi.
const mqttUrl = process.env.MQTT_URL;
const mqttConfigured = Boolean(mqttUrl) && !/xxxx/i.test(mqttUrl);

export const config = {
  port: Number(process.env.PORT) || 3000,
  boxId: process.env.BOX_ID || 'BOX01',
  webOrigin: process.env.WEB_ORIGIN || 'http://localhost:5173',
  // Isi sesuai jumlah proxy di depan server (mis. 1 di Render/Railway)
  trustProxy: process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) : false,
  // Mode Firebase aktif otomatis kalau service account tersedia; selain itu mode demo (memori).
  useFirebase,
  pinSecret,
  // Durasi PIN penghuni dapat diatur admin (menit). Nilai bawaan dipakai bila belum pernah diatur.
  pinTtl: { defaultMinutes: 30, minMinutes: 5, maxMinutes: 1440 },
  masterPinLength: 8,
  // Kapasitas kamar (orang): maksimal 3. Kamar yang dibuat otomatis saat pendaftaran berkapasitas 2.
  roomCapacity: { min: 1, max: 3, autoDefault: 2 },
  // Kotak dianggap KOSONG bila jarak ultrasonik setelah pintu ditutup >= nilai ini (cm); sama dengan
  // JARAK_PAKET_CM di firmware. Event door_closed hanya dipasangkan dengan pembukaan sampai batas waktu ini.
  box: { emptyMinCm: Number(process.env.BOX_EMPTY_CM) || 20, openWindowMs: 15 * 60 * 1000 },
  mqtt: {
    url: mqttConfigured ? mqttUrl : null,
    username: process.env.MQTT_USER || undefined,
    password: process.env.MQTT_PASS || undefined,
    prefix: (process.env.MQTT_PREFIX || 'parcelbox').replace(/\/+$/, ''),
    clientId: process.env.MQTT_CLIENT_ID || 'parcelbox-server',
  },
};

export const COURIERS = [
  'JNE', 'J&T', 'SiCepat', 'AnterAja', 'Shopee Express', 'Ninja Xpress',
  'Pos Indonesia', 'Lion Parcel', 'Gojek/Grab', 'Lainnya',
];

export const isValidTtl = (value) =>
  Number.isInteger(value) && value >= config.pinTtl.minMinutes && value <= config.pinTtl.maxMinutes;
