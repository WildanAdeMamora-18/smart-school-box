import './_env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeLabel, normalizeRoom, parsePackageInput, parseRegisterInput, parseRoomPatch, parseRoomRange, parseUserPatch } from '../src/validate.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const status = (fn) => { try { fn(); return 200; } catch (e) { return e.status; } };

test('nomor kamar dinormalisasi', () => {
  const cases = { '7': '07', '07': '07', '007': '07', '12': '12', '12a': '12A', '12A': '12A', '100': '100', ' 5 ': '05' };
  for (const [input, expected] of Object.entries(cases)) assert.equal(normalizeRoom(input), expected, input);
});

test('nomor kamar yang tidak valid ditolak (400)', () => {
  for (const bad of ['', '0', '00', '1234', 'A12', 'Kamar 3', '12AB', '1-2', null, undefined]) {
    assert.equal(status(() => normalizeRoom(bad)), 400, String(bad));
  }
});

test('rentang kamar: batas, urutan, dan jumlah maksimal', () => {
  assert.deepEqual(parseRoomRange({ from: 8, to: 10, capacity: 2 }).numbers, ['08', '09', '10']);
  assert.equal(status(() => parseRoomRange({ from: 5, to: 3, capacity: 2 })), 400);
  assert.equal(status(() => parseRoomRange({ from: 1, to: 150, capacity: 2 })), 400);
  assert.equal(status(() => parseRoomRange({ from: 0, to: 3, capacity: 2 })), 400);
  assert.equal(status(() => parseRoomRange({ from: 1, to: 1000, capacity: 2 })), 400);
  assert.equal(status(() => parseRoomRange({ from: 1, to: 3, capacity: 4 })), 400);
});

test('kapasitas kamar 1 sampai 3', () => {
  for (const ok of [1, 2, 3]) assert.equal(parseRoomPatch({ capacity: ok }).capacity, ok);
  for (const bad of [0, 4, 1.5, '2', null]) assert.equal(status(() => parseRoomPatch({ capacity: bad })), 400, String(bad));
  assert.equal(status(() => parseRoomPatch({})), 400);
  assert.equal(status(() => parseRoomPatch({ active: 'ya' })), 400);
});

test('nama harus nama orang (tanpa angka atau @)', () => {
  assert.deepEqual(parseRegisterInput({ name: '  Nixon   Prayoga ', room: '12' }), { name: 'Nixon Prayoga', room: '12' });
  for (const bad of ['akunbelajar13490', 'budi@gmail.com', 'A', '', '12345', 'x'.repeat(61)]) {
    assert.equal(status(() => parseRegisterInput({ name: bad, room: '12' })), 400, bad);
  }
});

test('label: nama depan + inisial belakang + kamar', () => {
  assert.equal(makeLabel('Nixon Prayoga', '12'), 'Nixon P. · Kamar 12');
  assert.equal(makeLabel('Budi', '07'), 'Budi · Kamar 07');
  assert.equal(makeLabel('Siti Nur Aini', '3A'), 'Siti A. · Kamar 3A');
});

test('perubahan penghuni oleh admin divalidasi', () => {
  assert.deepEqual(parseUserPatch({ status: 'active', room: '7' }), { status: 'active', room: '07' });
  assert.equal(status(() => parseUserPatch({ status: 'pending' })), 400);
  assert.equal(status(() => parseUserPatch({ role: 'admin' })), 400);
});

test('input paket: foto wajib dan harus gambar asli', () => {
  const body = { residentId: 'u1', courier: 'JNE' };
  assert.equal(status(() => parsePackageInput(body, undefined, 'box1')), 400);
  assert.equal(status(() => parsePackageInput(body, { buffer: Buffer.from('bukan gambar') }, 'box1')), 400);
  assert.equal(status(() => parsePackageInput({ ...body, courier: 'Tidak Ada' }, { buffer: png }, 'box1')), 400);
  assert.equal(status(() => parsePackageInput({ courier: 'JNE' }, { buffer: png }, 'box1')), 400);
  const ok = parsePackageInput({ ...body, trackingNumber: 'ABC12345' }, { buffer: png }, 'box1');
  assert.equal(ok.trackingNumber, null, 'nomor resi tidak lagi diterima');
  assert.equal(ok.boxId, 'box1');
});
