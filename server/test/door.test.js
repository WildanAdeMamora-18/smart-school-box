import './_env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPin, redeemPin } from '../src/services/pinService.js';
import { handleBoxMessage } from '../src/mqtt/handlers.js';
import { store } from '../src/store/index.js';

const BOX = 'box-door';
let seq = 0;
const evt = (type, extra = {}) => ({ eventId: `door-${String(++seq).padStart(8, '0')}`, type, at: Date.now(), ...extra });

// Menangkap notifikasi yang dikirim server (mode demo hanya mencatat ke konsol).
function captureNotify() {
  const sent = [];
  const original = store.notify;
  store.notify = async (user, msg) => { sent.push({ to: user.id, ...msg }); };
  return { sent, restore: () => { store.notify = original; } };
}

async function storedPackageFor(residentId) {
  const pkg = await store.createPackage({ residentId, courier: 'JNE', boxId: BOX, photoPath: 'x', photoUrl: 'x.jpg' });
  await store.markNextWaitingStored(BOX);
  return pkg;
}

test('PIN benar saja TIDAK menandai paket diambil; pintu ditutup + kotak kosong baru menandai', async () => {
  const pkg = await storedPackageFor('demo-001');
  const { pin } = await redeemPin('demo-001', BOX);
  const cap = captureNotify();
  try {
    await handleBoxMessage(BOX, 'event', evt('open_user', { pinHash: hashPin(pin), distanceBefore: 8 }));
    let now = (await store.listPackagesForResident?.('demo-001'))?.find((p) => p.id === pkg.id);
    now ??= (await store.snapshotForTests()).packages.find((p) => p.id === pkg.id);
    assert.equal(now.status, 'stored', 'belum diambil sebelum pintu ditutup');

    await handleBoxMessage(BOX, 'event', evt('door_closed', { distanceBefore: 8, distanceAfter: 40 }));
    const after = (await store.snapshotForTests()).packages.find((p) => p.id === pkg.id);
    assert.equal(after.status, 'picked');
    assert.equal(after.pickedBy, 'demo-001');
    const closed = cap.sent.find((n) => n.title === 'Pintu kotak tertutup');
    assert.equal(closed.to, 'demo-001', 'pembuka diberi tahu pintu tertutup');
    assert.match(closed.body, /diambil/);
  } finally { cap.restore(); }
});

test('pintu ditutup tetapi masih ada paket di dalam: status tetap stored', async () => {
  const pkg = await storedPackageFor('demo-002');
  const { pin } = await redeemPin('demo-002', BOX);
  const cap = captureNotify();
  try {
    await handleBoxMessage(BOX, 'event', evt('open_user', { pinHash: hashPin(pin) }));
    await handleBoxMessage(BOX, 'event', evt('door_closed', { distanceAfter: 9 }));
    const after = (await store.snapshotForTests()).packages.find((p) => p.id === pkg.id);
    assert.equal(after.status, 'stored');
    assert.match(cap.sent.find((n) => n.title === 'Pintu kotak tertutup').body, /Masih ada paket/);
  } finally { cap.restore(); }
});

test('door_closed tanpa pembukaan sebelumnya diabaikan, dan satu pembukaan hanya diproses sekali', async () => {
  const cap = captureNotify();
  try {
    await handleBoxMessage(BOX, 'event', evt('door_closed', { distanceAfter: 40 }));
    assert.equal(cap.sent.length, 0);

    const { pin } = await redeemPin('demo-003', BOX);
    await handleBoxMessage(BOX, 'event', evt('open_user', { pinHash: hashPin(pin) }));
    await handleBoxMessage(BOX, 'event', evt('door_closed', { distanceAfter: 40 }));
    const n = cap.sent.filter((x) => x.title === 'Pintu kotak tertutup').length;
    await handleBoxMessage(BOX, 'event', evt('door_closed', { distanceAfter: 40 }));
    assert.equal(cap.sent.filter((x) => x.title === 'Pintu kotak tertutup').length, n);
  } finally { cap.restore(); }
});

test('PIN master: SEMUA penghuni aktif menerima "Kotak paket dibuka", admin menerima peringatan khusus', async () => {
  const cap = captureNotify();
  try {
    await handleBoxMessage(BOX, 'event', evt('open_master'));
    const residents = await store.listActiveResidents();
    const opened = cap.sent.filter((n) => n.title === 'Kotak paket dibuka');
    assert.deepEqual(opened.map((n) => n.to).sort(), residents.map((r) => r.id).sort());
    assert.ok(opened.every((n) => n.body === 'Admin telah membuka kotak paket.'));
    assert.ok(cap.sent.some((n) => n.to === 'demo-admin' && n.title === 'PIN master digunakan'));
  } finally { cap.restore(); }
});

test('paket masuk tanpa input kurir: semua penghuni aktif dan admin diberi tahu', async () => {
  const cap = captureNotify();
  try {
    await handleBoxMessage('box-sensor', 'event', evt('package_in'));
    const residents = await store.listActiveResidents();
    const admins = await store.listAdmins();
    assert.deepEqual(cap.sent.map((n) => n.to).sort(), [...residents, ...admins].map((u) => u.id).sort());
    assert.ok(cap.sent.every((n) => n.title === 'Paket masuk tanpa data'));
  } finally { cap.restore(); }
});

test('paket tercatat sensor (tanpa penerima) ikut diambil saat kotak kosong setelah pintu ditutup', async () => {
  await handleBoxMessage(BOX, 'event', evt('package_in'));
  const sensorPkg = (await store.snapshotForTests()).packages.find((p) => p.boxId === BOX && p.residentId === null && p.status === 'stored');
  assert.ok(sensorPkg, 'paket sensor tercatat');
  await handleBoxMessage(BOX, 'event', evt('open_master'));
  await handleBoxMessage(BOX, 'event', evt('door_closed', { distanceAfter: 50 }));
  const after = (await store.snapshotForTests()).packages.find((p) => p.id === sensorPkg.id);
  assert.equal(after.status, 'picked');
});
