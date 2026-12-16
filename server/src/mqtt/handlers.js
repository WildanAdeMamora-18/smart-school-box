import { store } from '../store/index.js';
import { publishSync } from '../services/pinService.js';
import { config } from '../config.js';

const EVENT_TYPES = ['open_user', 'open_master', 'failed', 'door_closed', 'package_in'];
const EVENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const HASH_RE = /^[a-f0-9]{64}$/;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export async function handleBoxMessage(boxId, kind, data) {
  if (kind === 'status') return onStatus(boxId, data);
  if (kind === 'event') return onEvent(boxId, data);
}

async function onStatus(boxId, data) {
  const state = typeof data === 'string' ? data : data?.state;
  if (state !== 'online' && state !== 'offline') return;

  await store.setBoxStatus(boxId, state === 'online');
  console.log(`[box ${boxId}] ${state}`);
  if (state === 'online') await publishSync(boxId);
}

async function onEvent(boxId, data) {
  if (!data || typeof data !== 'object') return;
  if (!EVENT_TYPES.includes(data.type) || !EVENT_ID_RE.test(String(data.eventId ?? ''))) return;

  const now = Date.now();
  // Kotak tanpa jam valid mengirim `at: null`; saat itu pakai waktu terima server.
  const at = num(data.at) ?? now;
  const pinHash = HASH_RE.test(String(data.pinHash ?? '')) ? data.pinHash : null;

  // Pemilik PIN ditentukan dari catatan server, bukan dari klaim kotak.
  let userId = null;
  if (data.type === 'open_user' && pinHash) {
    const pin = await store.markPinUsed(pinHash, boxId);
    userId = pin?.userId ?? null;
    // Hanya PIN penghuni yang sedang aktif yang menjadi "terpakai" di pinStatus (kotak boleh melapor terlambat).
    if (pin?.type === 'user' && userId) {
      await store.markPinStatusUsed(userId, pin.expiresAt, at).catch((err) => console.error('Status PIN:', err.message));
    }
  }

  const created = await store.addAccessLog({
    id: data.eventId,
    boxId,
    userId,
    type: data.type,
    at,
    syncedAt: now,
    distanceBefore: num(data.distanceBefore),
    distanceAfter: num(data.distanceAfter),
  });
  if (!created) return; // duplikat (QoS 1 / antrean offline dikirim ulang)

  switch (data.type) {
    case 'open_user':
      return onUserOpen(boxId, userId, at);
    case 'open_master':
      await store.setLastOpen(boxId, { userId: null, label: 'Admin', type: 'master', at });
      await store.addBoxActivity({ boxId, type: 'opened_admin', actorLabel: 'Admin', at });
      // Semua penghuni aktif diberi tahu; admin menerima peringatan khusus di bawah.
      await broadcastOpened(boxId, 'Admin', null, { includeAdmins: false });
      return notifyAdmins('PIN master digunakan', `Kotak ${boxId} dibuka dengan PIN master.`);
    case 'door_closed':
      return onDoorClosed(boxId, data, at);
    case 'package_in':
      return onPackageIn(boxId);
    default:
  }
}

async function onUserOpen(boxId, userId, at) {
  if (!userId) return;
  const opener = await store.getResident(userId);
  const label = opener?.label ?? 'Penghuni';

  // Riwayat terbuka untuk semua penghuni aktif (transparansi): hanya nama pembuka, tanpa PIN/ID.
  await store.addBoxActivity({ boxId, type: 'opened', actorLabel: label, at });

  // Paket baru ditandai "diambil" saat pintu ditutup dan kotak terbukti kosong (lihat onDoorClosed),
  // bukan saat PIN dipakai: PIN benar belum berarti pintunya benar-benar dibuka atau paketnya diambil.
  await store.setLastOpen(boxId, { userId, label, type: 'user', at });

  await broadcastOpened(boxId, label, userId);

  // Pembuka sendiri tidak menerima siaran di atas; beri konfirmasi bahwa PIN-nya sudah dipakai.
  if (opener) {
    await safeNotify(opener, { title: 'PIN berhasil dipakai', body: 'Kotak paket dibuka. PIN Anda sudah tidak berlaku.', data: { boxId } });
  }
}

// Sensor magnet pintu melaporkan pintu sudah dibuka lalu ditutup lagi. Ultrasonik (distanceAfter) menentukan
// apakah kotak kosong: hanya bila kosong paket ditandai "diambil".
async function onDoorClosed(boxId, data, at) {
  const last = await store.getLastOpen(boxId);
  const age = last ? at - last.at : null;
  if (!last || age < -60_000 || age > config.box.openWindowMs) {
    console.log(`[box ${boxId}] door_closed tanpa pembukaan yang cocok, diabaikan`);
    return;
  }
  await store.clearLastOpen(boxId); // satu pembukaan hanya diproses sekali

  const after = num(data.distanceAfter);
  const hasPackage = after !== null && after > 2 && after < config.box.emptyMinCm;

  let picked = 0;
  if (!hasPackage) {
    if (last.userId) picked += await store.markPickedForUser(last.userId, at, boxId);
    picked += await store.markUnassignedPicked(boxId, last.userId ?? 'admin', at);
  }

  const body = hasPackage
    ? 'Pintu kotak sudah tertutup. Masih ada paket di dalam kotak.'
    : picked > 0
      ? 'Pintu kotak sudah tertutup. Paket sudah ditandai diambil.'
      : 'Pintu kotak sudah tertutup. Kotak kosong.';
  const message = { title: 'Pintu kotak tertutup', body, data: { boxId, packagesPicked: picked } };

  if (last.userId) {
    const opener = await store.getResident(last.userId);
    if (opener) await safeNotify(opener, message);
  } else {
    const admins = await store.listAdmins();
    await Promise.all(admins.map((admin) => safeNotify(admin, message)));
  }
}

// Semua penghuni aktif (dan admin) diberi tahu siapa yang membuka kotak, kecuali pembukanya sendiri.
async function broadcastOpened(boxId, label, exceptId, { includeAdmins = true } = {}) {
  const [residents, admins] = await Promise.all([
    store.listActiveResidents(),
    includeAdmins ? store.listAdmins() : [],
  ]);
  const recipients = new Map();
  for (const user of [...residents, ...admins]) {
    if (user.id !== exceptId) recipients.set(user.id, user);
  }
  await Promise.all(
    [...recipients.values()].map((user) =>
      safeNotify(user, { title: 'Kotak paket dibuka', body: `${label} telah membuka kotak paket.`, data: { boxId } }),
    ),
  );
}

async function onPackageIn(boxId) {
  const { pkg, matched } = await store.markNextWaitingStored(boxId);
  if (matched) {
    const owner = await store.getResident(pkg.residentId);
    if (owner) {
      await safeNotify(owner, { title: 'Paket sudah di kotak', body: 'Paket Anda sudah masuk ke kotak.', data: { packageId: pkg.id } });
    }
    return;
  }
  // Paket masuk tanpa input kurir: penerimanya tidak diketahui, jadi semua penghuni aktif dan admin diberi tahu.
  const [residents, admins] = await Promise.all([store.listActiveResidents(), store.listAdmins()]);
  const message = {
    title: 'Paket masuk tanpa data',
    body: 'Ada paket masuk ke kotak tanpa input kurir. Cek kotak jika Anda sedang menunggu paket.',
    data: { boxId, packageId: pkg.id },
  };
  await Promise.all([...residents, ...admins].map((user) => safeNotify(user, message)));
}

async function notifyAdmins(title, body) {
  const admins = await store.listAdmins();
  await Promise.all(admins.map((admin) => safeNotify(admin, { title, body })));
}

// Satu penerima yang gagal tidak boleh menggagalkan penerima lain maupun pemrosesan event.
async function safeNotify(user, message) {
  try {
    await store.notify(user, message);
  } catch (err) {
    console.error(`[notif] gagal ke ${user.label ?? user.id}:`, err.message);
  }
}
