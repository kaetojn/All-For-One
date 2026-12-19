// Sign in with Apple, on the web and in the iPhone app.
//
// Web: Apple posts back to /auth/apple/callback with a code; we swap it for an ID token, check that token,
// and sign the person in. Needs APPLE_SERVICES_ID, APPLE_TEAM_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY (a .p8
// key); without all four the web flow stays off.
//
// iPhone: the app posts the ID token and code Apple gave it to /auth/apple/native. The client there is the
// app's bundle ID, so it needs APPLE_BUNDLE_ID instead of APPLE_SERVICES_ID.
//
// Each stored refresh token keeps the client ID it was issued to, because Apple only revokes a token
// with the client that got it.

import { HttpError, newId, randomToken, sha256, b64url } from './auth.js';

const APPLE = 'https://appleid.apple.com';
const STATE_MS = 10 * 60 * 1000;
const enc = new TextEncoder();
const b64json = (value) => b64url(enc.encode(JSON.stringify(value)));
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export const appleEnabled = (env) => !!(env.APPLE_SERVICES_ID && env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY);
export const appleNativeEnabled = (env) => !!(env.APPLE_BUNDLE_ID && env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY);

// Passed in place of a nonce when a token carries none we can check (the one the native code exchange returns).
const ANY_NONCE = Symbol('any nonce');

// Only paths on this site. Browsers drop tabs and newlines and read a backslash as "/", so a tab or
// backslash after the first "/" could leave it: refuse control characters and backslashes outright,
// then resolve against this origin and compare.
function safeReturn(r, origin) {
  if (typeof r !== 'string' || !r.startsWith('/') || /[\u0000-\u001f\u007f\\]/.test(r)) return '/';
  try {
    const u = new URL(r, origin);
    // Dot segments can collapse "/.//host" to "//host", which a browser would read as another site.
    return u.origin === origin && !u.pathname.startsWith('//') ? u.pathname + u.search + u.hash : '/';
  } catch { return '/'; }
}

const redirectUri = (origin) => `${origin}/auth/apple/callback`;

export async function startUrl(db, env, origin, returnTo) {
  const state = randomToken();
  const nonce = randomToken();
  const now = Date.now();
  await db.batch([
    db.prepare(`DELETE FROM apple_states WHERE expires_at < ?`).bind(now),
    db.prepare(`INSERT INTO apple_states (state_hash, nonce, return_to, expires_at) VALUES (?, ?, ?, ?)`).bind(await sha256(state), nonce, safeReturn(returnTo, origin), now + STATE_MS),
  ]);
  const q = (v) => encodeURIComponent(v);
  return `${APPLE}/auth/authorize?response_type=code&response_mode=form_post&scope=name%20email&client_id=${q(env.APPLE_SERVICES_ID)}&redirect_uri=${q(redirectUri(origin))}&state=${q(state)}&nonce=${q(await sha256(nonce))}`;
}

// Apple wants the client secret as a short-lived ES256 JWT signed with the .p8 key. Its subject must be the
// client ID it is sent with: the Services ID on the web, the bundle ID for the app.
async function clientSecret(env, clientId) {
  const der = fromB64url(String(env.APPLE_PRIVATE_KEY).replace(/-----[^-]+-----/g, '').replace(/\\n|\s/g, ''));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const iat = Math.floor(Date.now() / 1000);
  const body = `${b64json({ alg: 'ES256', kid: env.APPLE_KEY_ID })}.${b64json({ iss: env.APPLE_TEAM_ID, iat, exp: iat + 300, aud: APPLE, sub: clientId })}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(body));
  return `${body}.${b64url(sig)}`;
}

async function postForm(send, path, fields) {
  return send(`${APPLE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
}

// Decoding errors can quote the text they choke on, so they are replaced: a token never reaches the logs.
function decodePart(part) {
  try { return JSON.parse(new TextDecoder().decode(fromB64url(part))); } catch { throw new Error('apple: malformed id_token'); }
}

async function readTokens(res) {
  try { return await res.json(); } catch { throw new Error('apple: unreadable token response'); }
}

async function verifyIdToken(env, token, audiences, expectedNonce, send) {
  const [h, p, s] = String(token || '').split('.');
  if (!h || !p || !s) throw new Error('apple: malformed id_token');
  const header = decodePart(h);
  if (header.alg !== 'RS256') throw new Error('apple: unexpected alg');
  const res = await send(`${APPLE}/auth/keys`);
  if (!res.ok) throw new Error(`apple: keys ${res.status}`);
  const jwk = ((await res.json()).keys || []).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('apple: unknown key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromB64url(s), enc.encode(`${h}.${p}`)))) throw new Error('apple: bad signature');
  const claims = decodePart(p);
  if (claims.iss !== APPLE) throw new Error('apple: wrong issuer');
  if (typeof claims.aud !== 'string' || !claims.aud || !audiences.includes(claims.aud)) throw new Error('apple: wrong audience');
  if (!(claims.exp * 1000 > Date.now())) throw new Error('apple: expired');
  if (expectedNonce !== ANY_NONCE && (typeof expectedNonce !== 'string' || claims.nonce !== expectedNonce)) throw new Error('apple: wrong nonce');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('apple: no subject');
  return claims;
}

export async function callback(db, env, form, origin, send = fetch) {
  const now = Date.now();
  // Claim the state in one statement so it works once, whatever happens next.
  const row = await db.prepare(`DELETE FROM apple_states WHERE state_hash = ? RETURNING nonce, return_to, expires_at`).bind(await sha256(String(form.get('state') || ''))).first();
  if (!row || row.expires_at < now) throw new Error('apple: unknown or expired state');
  const code = form.get('code');
  if (!code) throw new Error('apple: no code');

  const res = await postForm(send, '/auth/token', { client_id: env.APPLE_SERVICES_ID, client_secret: await clientSecret(env, env.APPLE_SERVICES_ID), code, grant_type: 'authorization_code', redirect_uri: redirectUri(origin) });
  if (!res.ok) throw new Error(`apple: token ${res.status}`);
  const tokens = await readTokens(res);
  const claims = await verifyIdToken(env, tokens.id_token, [env.APPLE_SERVICES_ID], await sha256(row.nonce), send);
  const refresh = typeof tokens.refresh_token === 'string' ? tokens.refresh_token : null;
  const { user } = await signInWithClaims(db, claims, refresh, env.APPLE_SERVICES_ID);
  return { user, returnTo: row.return_to };
}

// The iPhone app signed in with Apple and posts what Apple gave it. The token must be for the app and carry
// the hash of the nonce the app sent. Its code is then swapped at Apple, which works once, so a captured
// token can't be replayed; the swap also gives us the refresh token to revoke on account deletion.
export async function nativeSignIn(db, env, { id_token, code, nonce } = {}, send = fetch) {
  if (!appleNativeEnabled(env)) throw new Error('apple: native not set up');
  if (typeof nonce !== 'string' || !nonce) throw new Error('apple: no nonce');
  if (typeof code !== 'string' || !code) throw new Error('apple: no code');
  const audiences = [env.APPLE_BUNDLE_ID];
  const claims = await verifyIdToken(env, id_token, audiences, await sha256(nonce), send);

  const res = await postForm(send, '/auth/token', { client_id: env.APPLE_BUNDLE_ID, client_secret: await clientSecret(env, env.APPLE_BUNDLE_ID), code, grant_type: 'authorization_code' });
  if (!res.ok) throw new Error(`apple: token ${res.status}`);
  const tokens = await readTokens(res);
  const exchanged = await verifyIdToken(env, tokens.id_token, audiences, ANY_NONCE, send);
  if (exchanged.sub !== claims.sub) throw new Error('apple: code is for another subject');
  const refresh = typeof tokens.refresh_token === 'string' ? tokens.refresh_token : null;
  return signInWithClaims(db, claims, refresh, env.APPLE_BUNDLE_ID);
}

// Signs in the person Apple vouched for in `claims`. `refresh` is the refresh token Apple issued to `clientId`.
async function signInWithClaims(db, claims, refresh, clientId) {
  const created = new Date().toISOString();

  // 1. Seen this Apple ID before: same account (Apple only sends the email the first time).
  const linked = await db.prepare(`SELECT u.id, u.email FROM apple_accounts a JOIN users u ON u.id = a.user_id WHERE a.sub = ?`).bind(claims.sub).first();
  if (linked) {
    // The token and the client it was issued to are only ever replaced together.
    if (refresh) await db.prepare(`UPDATE apple_accounts SET refresh_token = ?, client_id = ? WHERE sub = ?`).bind(refresh, clientId, claims.sub).run();
    return { user: { id: linked.id, email: linked.email } };
  }
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  const verified = claims.email_verified === true || claims.email_verified === 'true';
  const existing = email ? await db.prepare(`SELECT id, email FROM users WHERE email = ?`).bind(email).first() : null;
  const link = (userId) => db.prepare(`INSERT INTO apple_accounts (sub, user_id, refresh_token, client_id, created_at) VALUES (?, ?, ?, ?, ?)`).bind(claims.sub, userId, refresh, clientId, created);

  // 2. Apple vouches for an email that already has an account: link it, unless it is linked to another Apple ID.
  if (existing && verified) {
    if (await db.prepare(`SELECT 1 FROM apple_accounts WHERE user_id = ?`).bind(existing.id).first()) throw new HttpError(409, 'apple_email_taken');
    await link(existing.id).run();
    return { user: { id: existing.id, email: existing.email } };
  }
  // 3. A new email: a new account with no password.
  if (email && !existing) {
    const id = newId();
    await db.batch([
      db.prepare(`INSERT INTO users (id, email, pass_hash, salt, created_at) VALUES (?, ?, '', '', ?)`).bind(id, email, created),
      db.prepare(`INSERT INTO profiles (user_id, updated_at) VALUES (?, ?)`).bind(id, created),
      link(id),
    ]);
    return { user: { id, email } };
  }
  // 4. The email is taken but Apple hasn't verified it, or there is no email and no match.
  throw new HttpError(409, 'apple_email_taken');
}

// `clientId` is the client the token was issued to; null means the web Services ID (rows from before it was
// stored). A function in its place is taken as `send`, for callers written before the parameter existed.
export async function revoke(env, refreshToken, clientId, send = fetch) {
  if (typeof clientId === 'function') { send = clientId; clientId = null; }
  const id = clientId || env.APPLE_SERVICES_ID;
  const res = await postForm(send, '/auth/revoke', { client_id: id, client_secret: await clientSecret(env, id), token: refreshToken, token_type_hint: 'refresh_token' });
  if (!res.ok) throw new Error(`apple: revoke ${res.status}`);
}
