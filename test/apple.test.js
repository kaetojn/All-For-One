import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { app, ORIGIN } from './helpers.js';

const SERVICES_ID = 'com.example.allforone.web';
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
function fakeApple() {
  const apple = { nextToken: null, tokenRequests: [], revoked: [] };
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
    assert.equal(claims.sub, SERVICES_ID);
    assert.equal(claims.aud, 'https://appleid.apple.com');
    assert.equal(claims.exp, claims.iat + 300);
    assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key: clientKey.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), 'client secret signature');
    assert.equal(form.get('client_id'), SERVICES_ID);
    if (u.pathname === '/auth/token') {
      apple.tokenRequests.push(Object.fromEntries(form));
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

function appleApp() {
  const apple = fakeApple();
  const a = app({
    APPLE_SERVICES_ID: SERVICES_ID,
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
