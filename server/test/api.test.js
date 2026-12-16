import './_env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { store } from '../src/store/index.js';
import { uploadsDir } from '../src/store/memoryStore.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const server = createApp().listen(0);
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}/api`;
test.after(() => server.close());

// Tiap permintaan memakai IP berbeda (TRUST_PROXY=1) agar pembatas laju per IP tidak ikut teruji.
let n = 0;
const call = async (method, url, who, body, form) => {
  n += 1;
  const headers = { 'x-forwarded-for': `10.9.${Math.floor(n / 250)}.${n % 250}` };
  if (who) headers.authorization = `Bearer demo:${who}`;
  if (body) headers['content-type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  let json = null;
  try { json = await res.json(); } catch { /* bukan JSON */ }
  return { s: res.status, j: json };
};
const register = (uid, name, room) => call('POST', '/users/register', uid, { name, room });

test('kesehatan server dan akses tanpa login', async () => {
  assert.equal((await call('GET', '/health')).j.ok, true);
  assert.equal((await call('GET', '/rooms')).s, 401);
  assert.equal((await call('POST', '/pins/redeem')).s, 401);
  assert.equal((await call('GET', '/pins/status')).s, 401);
  assert.equal((await call('GET', '/tidak-ada', 'demo-001')).s, 404);
});

test('kamar: mode longgar, kapasitas, mode ketat, dan siklus status', async (t) => {
  await t.test('daftar kosong lalu kamar otomatis berkapasitas 2', async () => {
    assert.deepEqual((await call('GET', '/rooms', 'uji-a')).j, []);
    const r = await register('uji-a', 'Nixon Prayoga', '12');
    assert.equal(r.s, 201);
    assert.equal(r.j.label, 'Nixon P. · Kamar 12');
    assert.deepEqual((await call('GET', '/rooms', 'uji-a')).j, [{ number: '12', capacity: 2, occupants: 1 }]);
    assert.equal((await register('uji-a', 'Nixon Prayoga', '12')).s, 200, 'daftar ulang idempoten');
  });
  await t.test('teman sekamar masuk, orang ketiga ditolak 409', async () => {
    assert.equal((await register('uji-b', 'Budi Santoso', '12')).s, 201);
    const r = await register('uji-c', 'Citra Dewi', '12');
    assert.equal(r.s, 409);
    assert.match(r.j.error, /sudah penuh/);
  });
  await t.test('nama akun dan format kamar salah ditolak', async () => {
    assert.equal((await register('uji-c', 'akunbelajar13490', '13')).s, 400);
    assert.equal((await register('uji-c', 'Citra Dewi', 'Kamar 3')).s, 400);
  });
  await t.test('admin membuat kamar lalu mode ketat berlaku', async () => {
    assert.equal((await call('POST', '/admin/rooms', 'uji-a', { number: '20', capacity: 2 })).s, 403, 'penghuni bukan admin');
    assert.equal((await call('POST', '/admin/rooms', 'demo-admin', { number: '20', capacity: 4 })).s, 400);
    assert.equal((await call('POST', '/admin/rooms', 'demo-admin', { number: '20', capacity: 2 })).s, 201);
    assert.equal((await call('POST', '/admin/rooms', 'demo-admin', { number: '20', capacity: 2 })).s, 409);
    const r = await register('uji-c', 'Citra Dewi', '77');
    assert.equal(r.s, 400);
    assert.match(r.j.error, /tidak tersedia/);
    assert.equal((await register('uji-c', 'Citra Dewi', '20')).s, 201);
  });
  await t.test('kapasitas tidak boleh di bawah jumlah penghuni; nonaktifkan kamar', async () => {
    assert.equal((await register('uji-d', 'Dedi Kurnia', '20')).s, 201);
    const low = await call('PATCH', '/admin/rooms/20', 'demo-admin', { capacity: 1 });
    assert.equal(low.s, 400);
    assert.match(low.j.error, /\(2\)/);
    assert.equal((await call('PATCH', '/admin/rooms/99', 'demo-admin', { active: false })).s, 404);
  });
  await t.test('inactive membebaskan tempat, aktifkan kembali ke kamar penuh 409', async () => {
    assert.equal((await call('PATCH', '/admin/users/uji-d', 'demo-admin', { status: 'inactive' })).s, 200);
    assert.equal((await register('uji-e', 'Eka Putri', '20')).s, 201);
    assert.equal((await call('PATCH', '/admin/users/uji-d', 'demo-admin', { status: 'active' })).s, 409);
  });
  await t.test('rentang kamar: yang sudah ada dilewati', async () => {
    const r = await call('POST', '/admin/rooms/range', 'demo-admin', { from: 20, to: 22, capacity: 3 });
    assert.deepEqual(r.j.created, ['21', '22']);
    assert.deepEqual(r.j.skipped, ['20']);
  });
});

test('PIN: status dari server mengikuti siklus hidupnya', async () => {
  assert.deepEqual((await call('GET', '/pins/status', 'demo-001')).j, { status: 'none' });
  const issued = await call('POST', '/pins/redeem', 'demo-001');
  assert.equal(issued.s, 201);
  assert.match(issued.j.pin, /^\d{6}$/);
  const st = (await call('GET', '/pins/status', 'demo-001')).j;
  assert.equal(st.status, 'active');
  assert.equal(st.expiresAt, issued.j.expiresAt);
  assert.equal(JSON.stringify(st).includes(issued.j.pin), false, 'angka PIN tidak boleh ada di status');
  assert.equal((await call('POST', '/pins/redeem', 'demo-admin')).s, 403, 'admin tidak meminta PIN');
  assert.equal((await call('POST', '/pins/redeem', 'uji-b')).s, 403, 'penghuni pending tidak boleh');
});

test('input paket: foto wajib; penerima harus ada', async () => {
  const send = (fields, withPhoto) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    if (withPhoto) form.append('photo', new Blob([png], { type: 'image/png' }), 'p.png');
    return call('POST', '/packages', null, null, form);
  };
  assert.equal((await send({ residentId: 'demo-001', courier: 'JNE' }, false)).s, 400);
  assert.equal((await send({ residentId: 'tidak-ada', courier: 'JNE' }, true)).s, 404);
  assert.equal((await send({ residentId: 'demo-001', courier: 'Kurir Aneh' }, true)).s, 400);
  const ok = await send({ residentId: 'demo-001', courier: 'JNE' }, true);
  assert.equal(ok.s, 201);
  assert.equal(ok.j.hasPhoto, true);
  assert.equal('trackingNumber' in ok.j, false);

  const pkg = store.snapshotForTests().packages.find((p) => p.id === ok.j.id);
  assert.equal(pkg.status, 'waiting');
  await fs.rm(path.join(uploadsDir, path.basename(pkg.photoUrl)), { force: true });
});
