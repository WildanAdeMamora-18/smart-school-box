import './_env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PHOTO_URL_TTL_SEC, signedPhotoPath, verifyPhotoSignature } from '../src/photos/signedUrl.js';

const parse = (path) => {
  const url = new URL(path, 'http://x');
  return { id: decodeURIComponent(url.pathname.split('/').pop()), exp: url.searchParams.get('exp'), sig: url.searchParams.get('sig') };
};

test('URL foto bertanda tangan valid selama 15 menit', () => {
  const { id, exp, sig } = parse(signedPhotoPath('paket-1'));
  assert.equal(PHOTO_URL_TTL_SEC, 900);
  assert.equal(verifyPhotoSignature(id, exp, sig), true);
});

test('tanda tangan palsu, id lain, atau kedaluwarsa ditolak', () => {
  const { id, exp, sig } = parse(signedPhotoPath('paket-1'));
  assert.equal(verifyPhotoSignature(id, exp, '0'.repeat(64)), false);
  assert.equal(verifyPhotoSignature(id, exp, sig.slice(0, -2) + (sig.endsWith('00') ? '11' : '00')), false);
  assert.equal(verifyPhotoSignature('paket-2', exp, sig), false);
  assert.equal(verifyPhotoSignature(id, Number(exp) + 1, sig), false);
  assert.equal(verifyPhotoSignature(id, exp, sig, Number(exp) + 1), false, 'sudah kedaluwarsa');
  assert.equal(verifyPhotoSignature(id, 'abc', sig), false);
  assert.equal(verifyPhotoSignature(id, undefined, undefined), false);
});
