import os from 'node:os';
import { config } from './config.js';
import { store } from './store/index.js';
import { createApp } from './app.js';
import { mqtt } from './mqtt/client.js';
import { handleBoxMessage } from './mqtt/handlers.js';

// Alamat jaringan komputer ini, untuk diisi di aplikasi HP (alamat server) dan firmware (MQTT_HOST).
// Adapter virtual (WSL, Docker, VMware, VirtualBox) dilewati karena tidak terjangkau dari perangkat lain.
function lanAddresses() {
  const skip = /vEthernet|WSL|docker|VMware|VirtualBox|Loopback|Bluetooth/i;
  return Object.entries(os.networkInterfaces())
    .filter(([name]) => !skip.test(name))
    .flatMap(([name, list]) => (list ?? []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => ({ name, ip: i.address })));
}

// Di Windows dua proses Node bisa sama-sama mendengarkan port yang sama, jadi port yang dipakai harus
// dicek dengan menghubungi server yang mungkin sudah berjalan (bukan mengandalkan galat EADDRINUSE).
async function serverLainBerjalan() {
  for (const host of ['127.0.0.1', '[::1]']) {
    try {
      const res = await fetch(`http://${host}:${config.port}/api/health`, { signal: AbortSignal.timeout(800) });
      if (res.ok) return true;
    } catch {
      /* tidak ada yang menjawab di alamat ini */
    }
  }
  return false;
}

if (await serverLainBerjalan()) {
  console.error(`Server lain sudah berjalan di port ${config.port}. Hentikan dulu (Ctrl+C di terminalnya), lalu jalankan lagi.`);
  console.error('Dua server sekaligus saling memutus koneksi MQTT (ID klien sama).');
  process.exit(1);
}

const server = createApp().listen(config.port, () => {
  console.log(`Server berjalan di http://localhost:${config.port} · mode: ${store.mode}`);
  for (const { name, ip } of lanAddresses()) {
    console.log(`  Dari HP/perangkat lain (${name}): http://${ip}:${config.port}  |  MQTT_HOST firmware: ${ip}`);
  }
  // MQTT baru disambungkan setelah port berhasil dipakai, supaya server kedua yang gagal start
  // tidak sempat memutus koneksi server pertama (ID klien MQTT sama).
  mqtt.start(handleBoxMessage);
});

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE'
    ? `Port ${config.port} sudah dipakai proses lain. Hentikan prosesnya atau ubah PORT di .env.`
    : `Server gagal berjalan: ${err.message}`);
  process.exit(1);
});
