import './_env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { effectiveStatus, hashPin, redeemPin } from '../src/services/pinService.js';
import { handleBoxMessage } from '../src/mqtt/handlers.js';
import { store } from '../src/store/index.js';

const BOX = 'box1';
let seq = 0;
const evt = (type, extra = {}) => ({ eventId: `evt-${String(++seq).padStart(8, '0')}`, type, at: Date.now(), ...extra });

test('hash PIN = HMAC-SHA256(rahasia, pin) heksadesimal huruf kecil (harus sama dengan firmware)', () => {
  assert.equal(hashPin('123456'), '3de34c85d9793982785731902b34842225d678b0ba5f23751ecf4164cc948b59');
  assert.equal(hashPin('123456'), crypto.createHmac('sha256', 'rahasia-uji-123').update('123456').digest('hex'));
  assert.match(hashPin('000000'), /^[a-f0-9]{64}$/);
});

test('redeem: PIN 6 digit, sekali pakai, hanya satu PIN aktif per penghuni', async () => {
  const a = await redeemPin('demo-001', BOX);
  assert.match(a.pin, /^\d{6}$/);
  assert.equal(a.expiresInSec, 1800);
  const b = await redeemPin('demo-001', BOX);
  const active = (await store.listActivePins(BOX)).filter((p) => p.userId === 'demo-001');
  assert.equal(active.length, 1, 'PIN lama otomatis dicabut');
  assert.equal(active[0].hash, hashPin(b.pin));
  assert.notEqual(active[0].hash, hashPin(a.pin));
});

test('status PIN: aktif, kedaluwarsa, terpakai', async () => {
  assert.deepEqual(effectiveStatus(null), { status: 'none' });
  const { pin, expiresAt } = await redeemPin('demo-002', BOX);
  let rec = await store.getPinStatus('demo-002');
  assert.equal(rec.status, 'active');
  assert.equal(rec.expiresAt, expiresAt);
  assert.equal(effectiveStatus(rec).status, 'active');
  assert.equal(effectiveStatus(rec, expiresAt + 1).status, 'expired', 'kedaluwarsa dihitung dari expiresAt');

  await handleBoxMessage(BOX, 'event', evt('open_user', { pinHash: hashPin(pin) }));
  rec = await store.getPinStatus('demo-002');
  assert.equal(rec.status, 'used');
  assert.ok(rec.usedAt > 0);
  assert.equal(effectiveStatus(rec, expiresAt + 1).status, 'used', 'terpakai tidak berubah jadi kedaluwarsa');
  assert.equal((await store.listActivePins(BOX)).some((p) => p.userId === 'demo-002'), false, 'sekali pakai');
});

test('event ganda (eventId sama) hanya diproses sekali', async () => {
  const { pin } = await redeemPin('demo-003', BOX);
  const e = evt('open_user', { pinHash: hashPin(pin) });
  await handleBoxMessage(BOX, 'event', e);
  const usedAt = (await store.getPinStatus('demo-003')).usedAt;
  await new Promise((r) => setTimeout(r, 5));
  await handleBoxMessage(BOX, 'event', { ...e, at: Date.now() });
  assert.equal((await store.getPinStatus('demo-003')).usedAt, usedAt);
});

test('PIN lama yang sudah dicabut tidak mengubah status PIN baru', async () => {
  const old = await redeemPin('demo-004', BOX);
  const fresh = await redeemPin('demo-004', BOX);
  await handleBoxMessage(BOX, 'event', evt('open_user', { pinHash: hashPin(old.pin) }));
  const rec = await store.getPinStatus('demo-004');
  assert.equal(rec.status, 'active');
  assert.equal(rec.expiresAt, fresh.expiresAt);
});

test('pencabutan saat penghuni dinonaktifkan mengubah status menjadi revoked', async () => {
  await redeemPin('demo-005', BOX);
  await store.revokePinStatus('demo-005');
  assert.equal((await store.getPinStatus('demo-005')).status, 'revoked');
  await store.revokePinStatus('demo-005'); // aman dipanggil ulang
  assert.equal((await store.getPinStatus('demo-005')).status, 'revoked');
});

test('PIN salah dan event tidak valid tidak merusak status', async () => {
  const { pin } = await redeemPin('demo-006', BOX);
  await handleBoxMessage(BOX, 'event', evt('failed'));
  await handleBoxMessage(BOX, 'event', { eventId: 'x', type: 'open_user' }); // eventId tidak valid
  await handleBoxMessage(BOX, 'event', evt('tidak_dikenal'));
  await handleBoxMessage(BOX, 'event', evt('open_user', { pinHash: 'bukan-hash' }));
  assert.equal((await store.getPinStatus('demo-006')).status, 'active');
  assert.ok(pin);
});

test('paket teman sekamar ikut diambil, paket kamar lain tidak', async () => {
  for (const [uid, name] of [['ra', 'Rina Alfa'], ['rb', 'Budi Beta']]) {
    await store.createResidentProfile({ uid, name, room: '30', label: `${name} · Kamar 30` });
    await store.updateResident(uid, { status: 'active' });
  }
  const photo = null;
  const forA = await store.createPackage({ residentId: 'ra', courier: 'JNE', trackingNumber: null, boxId: BOX, photo });
  await store.markNextWaitingStored(BOX);
  const other = await store.createPackage({ residentId: 'demo-001', courier: 'JNE', trackingNumber: null, boxId: BOX, photo });
  await store.markNextWaitingStored(BOX);

  const { pin } = await redeemPin('rb', BOX);
  await handleBoxMessage(BOX, 'event', evt('open_user', { pinHash: hashPin(pin) }));
  assert.equal(store.snapshotForTests().packages.find((p) => p.id === forA.id).status, 'stored', 'PIN saja belum cukup');
  await handleBoxMessage(BOX, 'event', evt('door_closed', { distanceAfter: 45 })); // pintu ditutup, kotak kosong

  const { packages } = store.snapshotForTests();
  const a = packages.find((p) => p.id === forA.id);
  assert.equal(a.status, 'picked');
  assert.equal(a.pickedBy, 'rb');
  assert.equal(packages.find((p) => p.id === other.id).status, 'stored');
});
