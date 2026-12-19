import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { app, ORIGIN } from './helpers.js';

const SERVICES_ID = 'com.example.allforone.web';
const BUNDLE_ID = 'com.kaetojn.allforone';
const TEAM_ID = 'TEAM123456';
const KEY_ID = 'KEY1234567';
const appleKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const clientKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });

const b64 = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
const fromB64 = (part) => JSON.parse(Buffer.from(part, 'base64url').toString());

function idToken(claims, key = appleKey.privateKey) {
  const body = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64(claims)}`;
  return `${body}.${sign('sha256', Buffer.from(body), key).toString('base64url')}`;
}

// Apple's side: hands out the JWKS and answers token requests with whatever id_token the test chose.
// `clientIds` are the client IDs this Apple knows: the web Services ID, and the bundle ID once native is set up.
// Setting `tokenStatus` makes the token endpoint refuse.
function fakeApple(clientIds = [SERVICES_ID]) {
  const apple = { nextToken: null, tokenStatus: 200, tokenRequests: [], revoked: [] };
  apple.fetch = async (url, init = {}) => {
    const u = new URL(url);
    assert.equal(u.origin, 'https://appleid.apple.com');
    if (u.pathname === '/auth/keys') {
      return Response.json({ keys: [{ ...appleKey.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
    }
    const form = new URLSearchParams(init.body);
    // The client secret must be an ES256 JWT signed with the configured key.
    const [h, p, s] = form.get('client_secret').split('.');
    const header = fromB64(h);
    const claims = fromB64(p);
    assert.deepEqual(header, { alg: 'ES256', kid: KEY_ID });
    assert.equal(claims.iss, TEAM_ID);
    // Apple requires the secret's subject to be the client ID it is sent with.
    assert.equal(claims.sub, form.get('client_id'));
    assert.equal(claims.aud, 'https://appleid.apple.com');
    assert.equal(claims.exp, claims.iat + 300);
    assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key: clientKey.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), 'client secret signature');
    assert.ok(clientIds.includes(form.get('client_id')), `unknown client_id ${form.get('client_id')}`);
    if (u.pathname === '/auth/token') {
      apple.tokenRequests.push(Object.fromEntries(form));
      if (apple.tokenStatus !== 200) return Response.json({ error: 'invalid_grant' }, { status: apple.tokenStatus });
      return Response.json({ id_token: apple.nextToken, refresh_token: 'r1', access_token: 'a1', token_type: 'Bearer' });
    }
    if (u.pathname === '/auth/revoke') {
      apple.revoked.push(Object.fromEntries(form));
      return new Response(null, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
  return apple;
}

function appleApp({ web = true, native = false } = {}) {
  const apple = fakeApple([...(web ? [SERVICES_ID] : []), ...(native ? [BUNDLE_ID] : [])]);
  const a = app({
    ...(web ? { APPLE_SERVICES_ID: SERVICES_ID } : {}),
    ...(native ? { APPLE_BUNDLE_ID: BUNDLE_ID } : {}),
    APPLE_TEAM_ID: TEAM_ID,
    APPLE_KEY_ID: KEY_ID,
    APPLE_PRIVATE_KEY: clientKey.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    APPLE_FETCH: apple.fetch,
  });
  return { a, apple };
}

async function start(a, returnTo) {
  const res = await a.call('GET', '/auth/apple' + (returnTo === undefined ? '' : '?return_to=' + encodeURIComponent(returnTo)));
  assert.equal(res.status, 302);
  const url = new URL(res.headers.get('Location'));
  return { url, state: url.searchParams.get('state'), nonce: url.searchParams.get('nonce') };
}

// Runs the whole flow: start, Apple signs a token with these claims (on top of valid defaults), callback.
// `cookie` replaces the browser's cookies on the callback (to post from a different browser).
async function appleSignIn({ a, apple }, claims = {}, { returnTo, key, state, cookie } = {}) {
  const started = await start(a, returnTo);
  const iat = Math.floor(Date.now() / 1000);
  apple.nextToken = idToken({ iss: 'https://appleid.apple.com', aud: SERVICES_ID, iat, exp: iat + 600, sub: 'apple-sub-1', nonce: started.nonce, ...claims }, key);
  const res = await a.call('POST', '/auth/apple/callback', new URLSearchParams({ state: state ?? started.state, code: 'c1' }), cookie === undefined ? {} : { Cookie: cookie });
  return { res, started };
}

const setsSession = (res) => res.headers.getSetCookie().some((c) => c.startsWith('afo_session='));
const clearsState = (res) => res.headers.getSetCookie().some((c) => c.startsWith('afo_apple_state=;') && /Max-Age=0/.test(c));

test('the sign-in link carries Apple’s required parameters and a hashed nonce', async () => {
  const { a } = appleApp();
  const { url, state, nonce } = await start(a);
  assert.equal(url.origin + url.pathname, 'https://appleid.apple.com/auth/authorize');
  assert.match(url.search, /scope=name%20email/);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('response_mode'), 'form_post');
  assert.equal(url.searchParams.get('client_id'), SERVICES_ID);
  assert.equal(url.searchParams.get('redirect_uri'), `${ORIGIN}/auth/apple/callback`);
  assert.ok(state.length >= 32 && nonce.length >= 32);
  assert.equal((await a.call('GET', '/api/state')).data.apple, true);
  assert.equal((await app().call('GET', '/api/state')).data.apple, false, 'off until all four secrets are set');
});

test('a new Apple user gets an account and a session', async () => {
  const ctx = appleApp();
  const { res } = await appleSignIn(ctx, { email: 'New@Example.com', email_verified: 'true' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), '/');
  assert.ok(setsSession(res));
  assert.ok(clearsState(res));
  const state = (await ctx.a.call('GET', '/api/state')).data;
  assert.equal(state.signed_in, true);
  assert.equal(state.user.email, 'new@example.com');
  assert.equal(state.apple, true);
  assert.equal(ctx.apple.tokenRequests[0].code, 'c1');
  assert.equal(ctx.apple.tokenRequests[0].grant_type, 'authorization_code');
  assert.equal(ctx.apple.tokenRequests[0].redirect_uri, `${ORIGIN}/auth/apple/callback`);
  const row = await ctx.a.env.DB.prepare(`SELECT a.refresh_token, u.pass_hash FROM apple_accounts a JOIN users u ON u.id = a.user_id`).first();
  assert.deepEqual({ ...row }, { refresh_token: 'r1', pass_hash: '' });
  // No password was set, so a password sign-in can't get in.
  ctx.a.signOut();
  assert.equal((await ctx.a.call('POST', '/api/login', { email: 'new@example.com', password: '' })).status, 401);
});

test('a returning Apple user without an email lands in the same account', async () => {
  const ctx = appleApp();
  await appleSignIn(ctx, { email: 'back@example.com', email_verified: true });
  const first = (await ctx.a.call('GET', '/api/state')).data.user;
  ctx.a.signOut();
  const { res } = await appleSignIn(ctx, {});
  assert.equal(res.headers.get('Location'), '/');
  assert.deepEqual((await ctx.a.call('GET', '/api/state')).data.user, first);
  assert.equal((await ctx.a.env.DB.prepare(`SELECT COUNT(*) AS n FROM users`).first()).n, 1);
});

test('a verified Apple email links to the existing password account', async () => {
  const ctx = appleApp();
  const signup = await ctx.a.call('POST', '/api/signup', { email: 'me@example.com', password: 'correct horse battery' });
  ctx.a.signOut();
  await appleSignIn(ctx, { email: 'ME@example.com', email_verified: true });
  assert.equal((await ctx.a.call('GET', '/api/state')).data.user.id, signup.data.user.id);
  // The password still works too.
  ctx.a.signOut();
  assert.equal((await ctx.a.call('POST', '/api/login', { email: 'me@example.com', password: 'correct horse battery' })).status, 200);
});

test('an unverified email that is already taken is refused', async () => {
  const ctx = appleApp();
  await ctx.a.call('POST', '/api/signup', { email: 'me@example.com', password: 'correct horse battery' });
  ctx.a.signOut();
  const { res } = await appleSignIn(ctx, { email: 'me@example.com', email_verified: 'false' });
  assert.equal(res.headers.get('Location'), '/?auth_error=apple_email_taken');
  assert.ok(!setsSession(res));
  const unknown = await appleSignIn(ctx, { sub: 'apple-sub-2' });
  assert.equal(unknown.res.headers.get('Location'), '/?auth_error=apple_email_taken', 'no email and no match');
  assert.equal((await ctx.a.env.DB.prepare(`SELECT COUNT(*) AS n FROM apple_accounts`).first()).n, 0);
});

test('a bad state, a wrong audience or an expired token is refused', async () => {
  const ctx = appleApp();
  const good = { email: 'x@example.com', email_verified: true };
  const now = Math.floor(Date.now() / 1000);
  // Each case must fail for its own reason, which the server logs.
  const cases = [
    [{ ...good }, { state: 'not-a-real-state', cookie: 'afo_apple_state=not-a-real-state' }, 'unknown or expired state'],
    [{ ...good, aud: 'com.someone.else' }, {}, 'wrong audience'],
    [{ ...good, exp: now - 10 }, {}, 'expired'],
    [{ ...good, iss: 'https://evil.example' }, {}, 'wrong issuer'],
    [{ ...good, nonce: 'wrong' }, {}, 'wrong nonce'],
    [{ ...good }, { key: otherKey.privateKey }, 'bad signature'],
  ];
  const logged = [];
  const realConsoleError = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    for (const [claims, opts, reason] of cases) {
      logged.length = 0;
      const { res } = await appleSignIn(ctx, claims, opts);
      assert.equal(res.status, 302);
      assert.equal(res.headers.get('Location'), '/?auth_error=apple', reason);
      assert.ok(!setsSession(res));
      assert.ok(clearsState(res));
      assert.deepEqual(logged, [`apple sign-in failed: apple: ${reason}`]);
    }
    assert.equal((await ctx.a.env.DB.prepare(`SELECT COUNT(*) AS n FROM users`).first()).n, 0);

    // A state works once.
    const { res, started } = await appleSignIn(ctx, good);
    assert.equal(res.headers.get('Location'), '/');
    ctx.a.signOut();
    logged.length = 0;
    const again = await ctx.a.call('POST', '/auth/apple/callback', new URLSearchParams({ state: started.state, code: 'c1' }), { Cookie: `afo_apple_state=${started.state}` });
    assert.equal(again.headers.get('Location'), '/?auth_error=apple');
    assert.ok(!setsSession(again));
    assert.deepEqual(logged, ['apple sign-in failed: apple: unknown or expired state']);
  } finally { console.error = realConsoleError; }
});

test('the callback only works in the browser that started it', async () => {
  const ctx = appleApp();
  const good = { email: 'v@example.com', email_verified: true };
  const realConsoleError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  try {
    for (const cookie of ['unrelated=1', 'afo_apple_state=someone-elses-state']) {
      logged.length = 0;
      const { res, started } = await appleSignIn(ctx, good, { cookie });
      assert.equal(res.headers.get('Location'), '/?auth_error=apple');
      assert.ok(!setsSession(res));
      assert.deepEqual(logged, ['apple sign-in failed: apple: state not from this browser']);
      assert.ok(await ctx.a.env.DB.prepare(`SELECT 1 FROM apple_states WHERE state_hash = ?`).bind(createHash('sha256').update(started.state).digest('base64url')).first(), 'state not used up');
    }
  } finally { console.error = realConsoleError; }
  assert.equal(ctx.apple.tokenRequests.length, 0);
  // The start sets the cookie Apple's cross-site POST will carry back.
  const res = await ctx.a.call('GET', '/auth/apple');
  const set = res.headers.getSetCookie().find((c) => c.startsWith('afo_apple_state='));
  assert.equal(set, `afo_apple_state=${new URL(res.headers.get('Location')).searchParams.get('state')}; Path=/auth/apple; HttpOnly; Secure; SameSite=None; Max-Age=600`);
});

test('a failure to start goes back to the app with an error', async () => {
  const ctx = appleApp();
  const realPrepare = ctx.a.env.DB.prepare;
  await ctx.a.call('GET', '/api/state');
  ctx.a.env.DB.prepare = (sql) => { if (sql.includes('apple_states')) throw new Error('db down'); return realPrepare(sql); };
  const realConsoleError = console.error;
  console.error = () => {};
  try {
    const res = await ctx.a.call('GET', '/auth/apple');
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('Location'), '/?auth_error=apple');
  } finally { console.error = realConsoleError; ctx.a.env.DB.prepare = realPrepare; }
});

test('return_to stays on this site', async () => {
  const ctx = appleApp();
  await appleSignIn(ctx, { email: 'r@example.com', email_verified: true });
  for (const returnTo of ['//evil.example', '/\t/evil.example', '/\\evil.example', 'https://evil.example/', '/ok\n', '/.//evil.example', '/..//evil.example', '/a/..//evil.example']) {
    const { res } = await appleSignIn(ctx, {}, { returnTo });
    assert.equal(res.headers.get('Location'), '/', JSON.stringify(returnTo));
  }
  const ok = await appleSignIn(ctx, {}, { returnTo: '/authorize?client_id=abc&state=x' });
  assert.equal(ok.res.headers.get('Location'), '/authorize?client_id=abc&state=x');
  const plain = await appleSignIn(ctx, {}, { returnTo: '/authorize?client_id=x' });
  assert.equal(plain.res.headers.get('Location'), '/authorize?client_id=x');
});

test('the Claude consent page offers Apple when it is set up', async () => {
  const ctx = appleApp();
  const reg = await ctx.a.call('POST', '/register', { client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] });
  const challenge = createHash('sha256').update('v'.repeat(43)).digest('base64url');
  const params = new URLSearchParams({ client_id: reg.data.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz' });
  const page = await ctx.a.call('GET', '/authorize?' + params);
  const href = page.data.match(/href="(\/auth\/apple\?return_to=[^"]+)"/);
  assert.ok(href, 'Continue with Apple link');
  const returnTo = new URL(href[1].replace(/&amp;/g, '&'), ORIGIN).searchParams.get('return_to');
  assert.equal(new URL(returnTo, ORIGIN).pathname, '/authorize');
  assert.equal(new URL(returnTo, ORIGIN).searchParams.get('client_id'), reg.data.client_id);

  const plain = app();
  const plainReg = await plain.call('POST', '/register', { client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] });
  params.set('client_id', plainReg.data.client_id);
  assert.doesNotMatch((await plain.call('GET', '/authorize?' + params)).data, /\/auth\/apple/, 'no Apple link without the secrets');
});

test('revoke sends the refresh token to Apple', async () => {
  const { revoke } = await import('../worker/apple.js');
  const ctx = appleApp();
  await revoke(ctx.a.env, 'r1', ctx.apple.fetch);
  assert.deepEqual({ token: ctx.apple.revoked[0].token, hint: ctx.apple.revoked[0].token_type_hint }, { token: 'r1', hint: 'refresh_token' });
});

// ---- Native Sign in with Apple (the iPhone app) ----

const sha = (text) => createHash('sha256').update(text).digest('base64url');
const NATIVE_FAIL = "Apple sign-in didn't work. Try again.";

// The app posts the id_token and code it got from Apple, with the raw nonce. `claims` go into the posted
// token; `exchanged` changes the token Apple's /auth/token hands back for the code.
async function nativeSignIn({ a, apple }, claims = {}, { exchanged = {}, nonce = 'raw-nonce-1', origin = ORIGIN, form = false, key } = {}) {
  const iat = Math.floor(Date.now() / 1000);
  const base = { iss: 'https://appleid.apple.com', aud: BUNDLE_ID, iat, exp: iat + 600, sub: 'apple-sub-1', nonce: sha(nonce), ...claims };
  const id_token = idToken(base, key);
  apple.nextToken = idToken({ ...base, ...exchanged });
  const fields = { id_token, code: 'c-native', nonce };
  const headers = origin ? { Origin: origin } : {};
  return a.call('POST', '/auth/apple/native', form ? new URLSearchParams(fields) : fields, headers);
}

async function quietly(fn) {
  const logged = [];
  const realConsoleError = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try { return { result: await fn(), logged }; } finally { console.error = realConsoleError; }
}

test('native sign-in creates an account and sets a session', async () => {
  const ctx = appleApp({ native: true });
  const res = await nativeSignIn(ctx, { email: 'Phone@Example.com', email_verified: true });
  assert.equal(res.status, 200);
  assert.equal(res.data.user.email, 'phone@example.com');
  assert.ok(setsSession(res));
  assert.equal(ctx.apple.tokenRequests.length, 1);
  const req = ctx.apple.tokenRequests[0];
  assert.equal(req.client_id, BUNDLE_ID);
  assert.equal(req.code, 'c-native');
  assert.equal(req.grant_type, 'authorization_code');
  assert.ok(!('redirect_uri' in req), 'no redirect_uri');
  assert.equal(fromB64(req.client_secret.split('.')[1]).sub, BUNDLE_ID);
  const row = await ctx.a.env.DB.prepare(`SELECT client_id, refresh_token, user_id FROM apple_accounts`).first();
  assert.deepEqual({ ...row }, { client_id: BUNDLE_ID, refresh_token: 'r1', user_id: res.data.user.id });
  const state = (await ctx.a.call('GET', '/api/state')).data;
  assert.equal(state.signed_in, true);
  assert.equal(state.user.id, res.data.user.id);
});

test('native sign-in with the same sub as a web sign-in lands in the same account', async () => {
  const ctx = appleApp({ native: true });
  await appleSignIn(ctx, { email: 'both@example.com', email_verified: true });
  const web = (await ctx.a.call('GET', '/api/state')).data.user;
  assert.equal((await ctx.a.env.DB.prepare(`SELECT client_id FROM apple_accounts`).first()).client_id, SERVICES_ID, 'web rows store the Services ID');
  ctx.a.signOut();
  const res = await nativeSignIn(ctx, {});
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.user, web);
  assert.equal((await ctx.a.env.DB.prepare(`SELECT COUNT(*) AS n FROM users`).first()).n, 1);
  // The new refresh token came from the bundle ID, so the row now pairs it with that client.
  assert.equal((await ctx.a.env.DB.prepare(`SELECT client_id FROM apple_accounts`).first()).client_id, BUNDLE_ID);
});

test('native sign-in rejects a token for another audience, a wrong nonce, or an expired token', async () => {
  const ctx = appleApp({ native: true });
  const now = Math.floor(Date.now() / 1000);
  const good = { email: 'n@example.com', email_verified: true };
  const cases = [
    [{ ...good, aud: SERVICES_ID }, {}, 'wrong audience'],
    [{ ...good, aud: 'com.someone.else' }, {}, 'wrong audience'],
    [{ ...good, nonce: sha('another-nonce') }, {}, 'wrong nonce'],
    [{ ...good, nonce: 'raw-nonce-1' }, {}, 'wrong nonce'],
    [{ ...good, exp: now - 10 }, {}, 'expired'],
    [{ ...good, iss: 'https://evil.example' }, {}, 'wrong issuer'],
    [{ ...good }, { key: otherKey.privateKey }, 'bad signature'],
  ];
  for (const [claims, opts, reason] of cases) {
    const { result: res, logged } = await quietly(() => nativeSignIn(ctx, claims, opts));
    assert.equal(res.status, 401, reason);
    assert.deepEqual(res.data, { error: NATIVE_FAIL });
    assert.ok(!setsSession(res));
    assert.deepEqual(logged, [`apple sign-in failed: apple: ${reason}`]);
  }
  assert.equal(ctx.apple.tokenRequests.length, 0, 'a bad token never reaches the code exchange');
  assert.equal((await ctx.a.env.DB.prepare(`SELECT COUNT(*) AS n FROM users`).first()).n, 0);
});

test('native sign-in fails when the code exchange fails', async () => {
  const ctx = appleApp({ native: true });
  ctx.apple.tokenStatus = 400;
  const { result: res, logged } = await quietly(() => nativeSignIn(ctx, { email: 'x@example.com', email_verified: true }));
  assert.equal(res.status, 401);
  assert.deepEqual(res.data, { error: NATIVE_FAIL });
  assert.ok(!setsSession(res));
  assert.deepEqual(logged, ['apple sign-in failed: apple: token 400']);
  assert.equal((await ctx.a.env.DB.prepare(`SELECT COUNT(*) AS n FROM users`).first()).n, 0);
});

test('native sign-in fails when the exchanged token is for someone else', async () => {
  const ctx = appleApp({ native: true });
  const { result: res, logged } = await quietly(() => nativeSignIn(ctx, { email: 'x@example.com', email_verified: true }, { exchanged: { sub: 'apple-sub-2' } }));
  assert.equal(res.status, 401);
  assert.deepEqual(res.data, { error: NATIVE_FAIL });
  assert.ok(!setsSession(res));
  assert.deepEqual(logged, ['apple sign-in failed: apple: code is for another subject']);
  // An exchanged token for another audience is refused too.
  const other = await quietly(() => nativeSignIn(ctx, { email: 'x@example.com', email_verified: true }, { exchanged: { aud: SERVICES_ID } }));
  assert.equal(other.result.status, 401);
  assert.deepEqual(other.logged, ['apple sign-in failed: apple: wrong audience']);
  assert.equal((await ctx.a.env.DB.prepare(`SELECT COUNT(*) AS n FROM users`).first()).n, 0);
});

test('native sign-in keeps the email-taken answer', async () => {
  const ctx = appleApp({ native: true });
  await ctx.a.call('POST', '/api/signup', { email: 'me@example.com', password: 'correct horse battery' });
  ctx.a.signOut();
  const res = await nativeSignIn(ctx, { email: 'me@example.com', email_verified: 'false' });
  assert.equal(res.status, 409);
  assert.deepEqual(res.data, { error: 'apple_email_taken' });
  assert.ok(!setsSession(res));
});

test('native sign-in refuses a request without this site as Origin', async () => {
  const ctx = appleApp({ native: true });
  for (const origin of [null, 'https://evil.example']) {
    const res = await nativeSignIn(ctx, { email: 'x@example.com', email_verified: true }, { origin });
    assert.equal(res.status, 403, String(origin));
    assert.ok(!setsSession(res));
  }
  assert.equal(ctx.apple.tokenRequests.length, 0);
});

test('native sign-in refuses a form post', async () => {
  const ctx = appleApp({ native: true });
  const res = await nativeSignIn(ctx, { email: 'x@example.com', email_verified: true }, { form: true });
  assert.equal(res.status, 403);
  assert.ok(!setsSession(res));
  // text/plain is the other body a cross-site form or a simple fetch can send without a preflight.
  const { default: worker } = await import('../worker/index.js');
  const iat = Math.floor(Date.now() / 1000);
  const id_token = idToken({ iss: 'https://appleid.apple.com', aud: BUNDLE_ID, iat, exp: iat + 600, sub: 'apple-sub-1', nonce: sha('n') });
  const plain = await worker.fetch(new Request(ORIGIN + '/auth/apple/native', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' }, body: JSON.stringify({ id_token, code: 'c', nonce: 'n' }) }), ctx.a.env);
  assert.equal(plain.status, 403);
  assert.ok(!plain.headers.getSetCookie().length);
  assert.equal(ctx.apple.tokenRequests.length, 0);
});

test('native sign-in is not there until it is set up', async () => {
  const ctx = appleApp();
  const res = await nativeSignIn(ctx, { email: 'x@example.com', email_verified: true });
  assert.equal(res.status, 404);
  assert.deepEqual(res.data, { error: 'Not found.' });
});

test('deleting an account revokes with the stored client ID', async () => {
  const ctx = appleApp({ native: true });
  await appleSignIn(ctx, { email: 'web@example.com', email_verified: true });
  assert.equal((await ctx.a.env.DB.prepare(`SELECT client_id FROM apple_accounts`).first()).client_id, SERVICES_ID);
  assert.equal((await ctx.a.call('POST', '/api/account/delete', { confirm: 'DELETE' })).status, 200);
  assert.equal(ctx.apple.revoked.length, 1);
  assert.equal(ctx.apple.revoked[0].client_id, SERVICES_ID);
  assert.equal(fromB64(ctx.apple.revoked[0].client_secret.split('.')[1]).sub, SERVICES_ID);

  // A row from before client IDs were stored counts as the web Services ID.
  await ctx.a.call('POST', '/api/signup', { email: 'old@example.com', password: 'correct horse battery' });
  const uid = (await ctx.a.call('GET', '/api/state')).data.user.id;
  await ctx.a.env.DB.prepare(`INSERT INTO apple_accounts (sub, user_id, refresh_token, created_at) VALUES ('old-sub', ?, 'r-old', 'x')`).bind(uid).run();
  assert.equal((await ctx.a.call('POST', '/api/account/delete', { confirm: 'DELETE' })).status, 200);
  assert.deepEqual({ token: ctx.apple.revoked[1].token, client_id: ctx.apple.revoked[1].client_id }, { token: 'r-old', client_id: SERVICES_ID });
});

test('deleting a native-linked account revokes with the bundle ID', async () => {
  const ctx = appleApp({ native: true });
  assert.equal((await nativeSignIn(ctx, { email: 'phone@example.com', email_verified: true })).status, 200);
  assert.equal((await ctx.a.call('POST', '/api/account/delete', { confirm: 'DELETE' })).status, 200);
  assert.equal(ctx.apple.revoked.length, 1);
  const sent = ctx.apple.revoked[0];
  assert.equal(sent.client_id, BUNDLE_ID);
  assert.equal(sent.token, 'r1');
  const secret = fromB64(sent.client_secret.split('.')[1]);
  assert.equal(secret.sub, BUNDLE_ID);
  assert.equal(secret.iss, TEAM_ID);

  // With native sign-in no longer set up, a native row is left alone rather than revoked as the web client.
  const webOnly = appleApp();
  await webOnly.a.call('POST', '/api/signup', { email: 'p@example.com', password: 'correct horse battery' });
  const uid = (await webOnly.a.call('GET', '/api/state')).data.user.id;
  await webOnly.a.env.DB.prepare(`INSERT INTO apple_accounts (sub, user_id, refresh_token, created_at, client_id) VALUES ('s', ?, 'r', 'x', ?)`).bind(uid, BUNDLE_ID).run();
  const { result: gone, logged } = await quietly(() => webOnly.a.call('POST', '/api/account/delete', { confirm: 'DELETE' }));
  assert.equal(gone.status, 200);
  assert.deepEqual(logged, [], 'no revoke attempted');
  assert.equal(webOnly.apple.revoked.length, 0);
});

test('apple_native is false until the four secrets are set', async () => {
  const { appleNativeEnabled } = await import('../worker/apple.js');
  const full = { APPLE_BUNDLE_ID: BUNDLE_ID, APPLE_TEAM_ID: TEAM_ID, APPLE_KEY_ID: KEY_ID, APPLE_PRIVATE_KEY: 'pem' };
  assert.equal(appleNativeEnabled(full), true);
  for (const name of Object.keys(full)) assert.equal(appleNativeEnabled({ ...full, [name]: '' }), false, name);
  assert.equal((await app().call('GET', '/api/state')).data.apple_native, false);
  assert.equal((await appleApp().a.call('GET', '/api/state')).data.apple_native, false, 'the web secrets alone are not enough');
  const ctx = appleApp({ web: false, native: true });
  const state = (await ctx.a.call('GET', '/api/state')).data;
  assert.equal(state.apple_native, true);
  assert.equal(state.apple, false);
  await nativeSignIn(ctx, { email: 'only@example.com', email_verified: true });
  const signedIn = (await ctx.a.call('GET', '/api/state')).data;
  assert.equal(signedIn.signed_in, true);
  assert.equal(signedIn.apple_native, true);
});
