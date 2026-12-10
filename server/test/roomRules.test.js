import './_env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { countsTowardRoom, isLenient, planRoomChanges } from '../src/services/roomRules.js';

const rooms = { 12: { capacity: 2, occupants: 1, active: true }, 13: { capacity: 1, occupants: 1, active: true }, 14: { capacity: 2, occupants: 0, active: false } };
const getRoom = (n) => rooms[n];
const run = (o) => { try { return planRoomChanges({ getRoom, lenient: false, requireActive: true, ...o }); } catch (e) { return e.status; } };

test('hanya pending dan active yang memakai tempat', () => {
  assert.equal(countsTowardRoom('pending'), true);
  assert.equal(countsTowardRoom('active'), true);
  assert.equal(countsTowardRoom('inactive'), false);
});

test('mode longgar hanya bila belum ada kamar buatan admin', () => {
  assert.equal(isLenient([]), true);
  assert.equal(isLenient([{ autoCreated: true }]), true);
  assert.equal(isLenient([{ autoCreated: true }, { autoCreated: false }]), false);
});

test('daftar ke kamar yang masih ada tempat menambah satu', () => {
  assert.deepEqual(run({ oldCounted: false, newCounted: true, newRoom: '12' }), [{ number: '12', delta: 1 }]);
});

test('kamar penuh ditolak 409', () => {
  assert.equal(run({ oldCounted: false, newCounted: true, newRoom: '13' }), 409);
});

test('kamar nonaktif atau tidak dikenal ditolak 400 pada mode ketat', () => {
  assert.equal(run({ oldCounted: false, newCounted: true, newRoom: '14' }), 400);
  assert.equal(run({ oldCounted: false, newCounted: true, newRoom: '99' }), 400);
});

test('mode longgar membuat kamar otomatis berkapasitas 2', () => {
  assert.deepEqual(run({ oldCounted: false, newCounted: true, newRoom: '99', lenient: true }), [{ number: '99', delta: 1, create: { capacity: 2 } }]);
});

test('menonaktifkan penghuni membebaskan tempat', () => {
  assert.deepEqual(run({ oldCounted: true, oldRoom: '12', newCounted: false, newRoom: '12' }), [{ number: '12', delta: -1 }]);
});

test('persetujuan (pending ke active) tidak mengubah hitungan', () => {
  assert.deepEqual(run({ oldCounted: true, oldRoom: '12', newCounted: true, newRoom: '12', requireActive: false }), []);
});

test('mengaktifkan kembali ke kamar penuh ditolak 409', () => {
  assert.equal(run({ oldCounted: false, oldRoom: '13', newCounted: true, newRoom: '13', requireActive: false }), 409);
});

test('pindah kamar: kurangi kamar lama, tambah kamar baru', () => {
  assert.deepEqual(run({ oldCounted: true, oldRoom: '13', newCounted: true, newRoom: '12' }), [{ number: '13', delta: -1 }, { number: '12', delta: 1 }]);
});

test('pindah ke kamar penuh ditolak dan tidak mengubah apa pun', () => {
  assert.equal(run({ oldCounted: true, oldRoom: '12', newCounted: true, newRoom: '13' }), 409);
});
