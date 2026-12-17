'use strict';
/* One-way PIN hashing (scrypt, built into Node, no extra packages). Runs in the main process only. */
const crypto = require('crypto');
const N = 16384, R = 8, P = 1, KEYLEN = 32;

const scrypt = (pin, salt, n, r, p) => new Promise((res, rej) =>
  crypto.scrypt(pin, salt, KEYLEN, { N: n, r, p, maxmem: 128 * 1024 * 1024 }, (e, k) => (e ? rej(e) : res(k))));

async function hashPin(pin) {
  if (typeof pin !== 'string' || pin.length < 4 || pin.length > 64) throw new Error('bad PIN');
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pin, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;   // settings travel with the hash, so they can be raised later
}

async function verifyPin(stored, pin) {
  try {
    if (typeof stored !== 'string' || typeof pin !== 'string' || pin.length > 64) return false;
    const [alg, n, r, p, s, h] = stored.split('$');
    if (alg !== 'scrypt') return false;
    const nn = +n, rr = +r, pp = +p;
    if (!(nn >= 1024 && nn <= 131072 && (nn & (nn - 1)) === 0 && rr >= 1 && rr <= 16 && pp >= 1 && pp <= 4)) return false;   // a tampered file cannot make us burn memory
    const want = Buffer.from(h, 'base64');
    const got = await scrypt(pin, Buffer.from(s, 'base64'), nn, rr, pp);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  } catch (_) { return false; }
}

module.exports = { hashPin, verifyPin };
