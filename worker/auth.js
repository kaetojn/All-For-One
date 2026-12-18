// Accounts and sessions. Passwords are hashed with PBKDF2; sessions are signed tokens in a cookie.
// The signing key is generated on first use and kept in the meta table, so there is no secret to set up.

import { mailer } from './email.js';

const enc = new TextEncoder();
const COOKIE = 'afo_session';
const SESSION_DAYS = 30;

export const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export const randomToken = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));
export const newId = () => crypto.randomUUID();

export async function sha256(text) {
  return b64url(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

export async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64url(salt), iterations: 100000 }, key, 256);
  return b64url(bits);
}

function sameString(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

let cachedKey = null;
export function resetKeyCache() { cachedKey = null; }

async function signingKey(db) {
  if (cachedKey) return cachedKey;
  await db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('session_key', ?)`).bind(randomToken(48)).run();
  const row = await db.prepare(`SELECT value FROM meta WHERE key = 'session_key'`).first();
  cachedKey = await crypto.subtle.importKey('raw', enc.encode(row.value), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return cachedKey;
}

async function sign(db, payload) {
  return b64url(await crypto.subtle.sign('HMAC', await signingKey(db), enc.encode(payload)));
}

// Anyone can sign up; an email can only be used once.
function checkNewPassword(password) {
  if (String(password || '').length < 10) throw new HttpError(400, 'Use a password of at least 10 characters.');
}

export async function signUp(db, email, password) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  checkNewPassword(password);
  if (await db.prepare(`SELECT 1 FROM users WHERE email = ?`).bind(email).first()) throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
  const id = newId();
  const salt = randomToken(16);
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`INSERT INTO users (id, email, pass_hash, salt, created_at) VALUES (?, ?, ?, ?, ?)`).bind(id, email, await hashPassword(password, salt), salt, now),
    db.prepare(`INSERT INTO profiles (user_id, updated_at) VALUES (?, ?)`).bind(id, now),
  ]);
  return { id, email };
}

export async function checkPassword(db, email, password) {
  email = String(email || '').trim().toLowerCase();
  const user = await db.prepare(`SELECT id, email, pass_hash, salt FROM users WHERE email = ?`).bind(email).first();
  // Hash even when the account doesn't exist, so the response time doesn't reveal which emails are registered.
  const hash = await hashPassword(String(password || ''), user ? user.salt : 'AAAAAAAAAAAAAAAAAAAAAA');
  if (!user || !sameString(hash, user.pass_hash)) throw new HttpError(401, 'Wrong email or password.');
  return { id: user.id, email: user.email };
}

export async function sessionCookie(db, userId) {
  const row = await db.prepare(`SELECT session_gen FROM users WHERE id = ?`).bind(userId).first();
  const payload = b64url(enc.encode(JSON.stringify({ uid: userId, gen: row ? row.session_gen : 0, exp: Date.now() + SESSION_DAYS * 86400000 })));
  const token = `${payload}.${await sign(db, payload)}`;
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}

export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

export async function sessionUser(db, request) {
  const match = (request.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!match) return null;
  const [payload, sig] = match[1].split('.');
  if (!payload || !sig || !sameString(sig, await sign(db, payload))) return null;
  let data;
  try { data = JSON.parse(new TextDecoder().decode(fromB64url(payload))); } catch { return null; }
  if (!data.uid || data.exp < Date.now()) return null;
  const user = await db.prepare(`SELECT id, email, session_gen FROM users WHERE id = ?`).bind(data.uid).first();
  if (!user || (data.gen || 0) !== user.session_gen) return null;
  return { id: user.id, email: user.email };
}

const RESET_HOUR = 3600000;
const MAX_RESETS_PER_HOUR = 3;

// Never reveals whether the email has an account. The database work is the same either way.
export async function requestReset(db, env, email, origin) {
  email = String(email || '').trim().toLowerCase();
  const user = await db.prepare(`SELECT id, pass_hash FROM users WHERE email = ?`).bind(email).first();
  const now = Date.now();
  const recent = await db.prepare(`SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND created_at > ?`).bind(user ? user.id : '', now - RESET_HOUR).first();
  const token = randomToken();
  const tokenHash = await sha256(token);
  const allowed = !!user && !!user.pass_hash && recent.n < MAX_RESETS_PER_HOUR;
  // Unknown or ineligible: run an insert that stores nothing (WHERE 0), so the database work stays alike.
  await (allowed
    ? db.prepare(`INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`).bind(tokenHash, user.id, now, now + RESET_HOUR)
    : db.prepare(`INSERT INTO password_resets (token_hash, user_id, created_at, expires_at, used_at) SELECT ?, '', ?, ?, ? WHERE 0`).bind(tokenHash, now, now, now)
  ).run();
  if (!allowed) return;
  // A send failure must not change the response, or it would reveal that the account exists.
  try {
    await mailer(env).send({
      to: email,
      subject: 'Reset your All For One password',
      text: `Use this link to choose a new password:\n\n${origin}/?reset=${token}\n\nThe link lasts an hour. If you didn't ask for it, you can ignore this email.`,
    });
  } catch (e) {
    console.error('reset email failed:', e && e.message);
  }
}

export async function resetPassword(db, token, password) {
  checkNewPassword(password);
  const now = Date.now();
  // Claim the token in one statement so two requests can't both use it.
  const claimed = await db.prepare(`UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id`).bind(now, await sha256(String(token || '')), now).first();
  if (!claimed) throw new HttpError(400, 'This reset link has expired or was already used. Ask for a new one.');
  const salt = randomToken(16);
  // Bumping session_gen signs out every session issued before the reset, and Claude connector access ends too.
  await db.batch([
    db.prepare(`UPDATE users SET pass_hash = ?, salt = ?, session_gen = session_gen + 1 WHERE id = ?`).bind(await hashPassword(password, salt), salt, claimed.user_id),
    db.prepare(`UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL`).bind(now, claimed.user_id),
    db.prepare(`DELETE FROM oauth_tokens WHERE user_id = ?`).bind(claimed.user_id),
    db.prepare(`DELETE FROM oauth_codes WHERE user_id = ?`).bind(claimed.user_id),
  ]);
  return db.prepare(`SELECT id, email FROM users WHERE id = ?`).bind(claimed.user_id).first();
}

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
