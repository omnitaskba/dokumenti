// Admin authentication: scrypt password hash, signed session cookie with an
// in-memory session store, CSRF tokens.

import { scrypt as scryptCb, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const KEYLEN = 32;

export const SESSION_COOKIE = '__Host-dk_session';
export const LOGIN_CSRF_COOKIE = '__Host-dk_csrf';

/** Hash format: scrypt:N:r:p:salt:hash (salt and hash base64url). No '$', so it is safe in .env files. */
export async function hashPassword(password, { N = 16384, r = 8, p = 1 } = {}) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', N, r, p, salt.toString('base64url'), key.toString('base64url')].join(':');
}

export async function verifyPassword(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB, hashB] = parts;
  const expected = Buffer.from(hashB, 'base64url');
  if (expected.length < 16) return false;
  try {
    const key = await scrypt(String(password), Buffer.from(saltB, 'base64url'), expected.length, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: 256 * 1024 * 1024,
    });
    return timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export class Sessions {
  constructor(secret, hours, now = () => Date.now()) {
    this.key = secret ? Buffer.from(secret) : randomBytes(32);
    this.ttl = hours * 3600_000;
    this.now = now;
    this.map = new Map(); // id -> { expires, csrf }
  }

  sign(id) {
    return createHmac('sha256', this.key).update(id).digest('base64url');
  }

  create() {
    const id = randomBytes(24).toString('base64url');
    const s = { expires: this.now() + this.ttl, csrf: randomBytes(24).toString('base64url') };
    this.map.set(id, s);
    for (const [k, v] of this.map) if (v.expires <= this.now()) this.map.delete(k);
    return { cookie: `${id}.${this.sign(id)}`, session: s };
  }

  /** Returns { id, csrf } for a valid cookie value, else null. */
  get(cookie) {
    if (typeof cookie !== 'string') return null;
    const i = cookie.indexOf('.');
    if (i < 1) return null;
    const id = cookie.slice(0, i);
    if (!safeEqual(cookie.slice(i + 1), this.sign(id))) return null;
    const s = this.map.get(id);
    if (!s) return null;
    if (s.expires <= this.now()) {
      this.map.delete(id);
      return null;
    }
    return { id, csrf: s.csrf };
  }

  destroy(id) {
    this.map.delete(id);
  }

  cookieHeader(value) {
    return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(this.ttl / 1000)}`;
  }

  static clearCookie(name = SESSION_COOKIE) {
    return `${name}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
  }
}

export const newToken = () => randomBytes(24).toString('base64url');

/** Same-origin check for POSTs, in addition to the CSRF token. */
export function sameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true; // older clients; the token still applies
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}
