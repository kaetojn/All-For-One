// All For One backend: one Cloudflare Worker.
//
// It does four jobs:
//   1. Serves the web app from public/.
//   2. Accounts and the app's own API (/api/*), signed in with a cookie.
//   3. OAuth sign-in for Claude (/oauth/*, /.well-known/*).
//   4. The Claude connector (/mcp).
//   5. Reminders, on a 15-minute timer.
//
// Bindings (wrangler.toml): DB is the D1 database, ASSETS is the public/ folder, PHOTOS is the R2 bucket.
// The server never calls an AI itself: photo estimates come from Claude's connector or from the user's browser.

import { ensureSchema } from './schema.js';
import { HttpError, signUp, checkPassword, requestReset, resetPassword, sessionCookie, clearCookie, sessionUser } from './auth.js';
import * as oauth from './oauth.js';
import * as apple from './apple.js';
import { deleteAccount } from './account.js';
import { mcp } from './mcp.js';
import * as store from './store.js';
import * as workouts from './workouts.js';
import * as health from './health.js';
import * as coach from './coach.js';
import * as meals from './meals.js';
import * as photos from './photos.js';
import * as bodyShape from './body.js';

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
const redirect = (location, headers = {}) => new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store', ...headers } });

// Sign in with Apple. The callback is a cross-site form POST from Apple, so it sits outside api() and its
// Origin check. Two things tie it to a sign-in this browser started: the single-use state, and a cookie
// holding that state (SameSite=None, because Apple's POST is cross-site), so someone can't post their own
// state and code from your browser and sign you into their account.
const APPLE_STATE_COOKIE = 'afo_apple_state';
const appleStateCookie = (value, maxAge) => `${APPLE_STATE_COOKIE}=${value}; Path=/auth/apple; HttpOnly; Secure; SameSite=None; Max-Age=${maxAge}`;

async function appleAuth(db, request, url, env) {
  if (url.pathname === '/auth/apple' && request.method === 'GET') {
    try {
      if (!apple.appleEnabled(env)) throw new Error('apple: not set up');
      const location = await apple.startUrl(db, env, url.origin, url.searchParams.get('return_to'));
      return redirect(location, { 'Set-Cookie': appleStateCookie(new URL(location).searchParams.get('state'), 600) });
    } catch (e) {
      console.error('apple sign-in failed:', e && e.message);
      return redirect('/?auth_error=apple');
    }
  }
  if (url.pathname === '/auth/apple/callback' && request.method === 'POST') {
    const headers = new Headers({ Location: '/', 'Cache-Control': 'no-store' });
    headers.append('Set-Cookie', appleStateCookie('', 0));
    try {
      if (!apple.appleEnabled(env)) throw new Error('apple: not set up');
      const form = new URLSearchParams(await request.text());
      const cookie = (request.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${APPLE_STATE_COOKIE}=([^;]+)`));
      // Checked before the state is claimed, so a forged post can't use up someone else's sign-in.
      if (!cookie || cookie[1] !== form.get('state')) throw new Error('apple: state not from this browser');
      const { user, returnTo } = await apple.callback(db, env, form, url.origin, env.APPLE_FETCH || fetch);
      headers.set('Location', returnTo);
      headers.append('Set-Cookie', await sessionCookie(db, user.id));
    } catch (e) {
      const taken = e instanceof HttpError && e.message === 'apple_email_taken';
      if (!taken) console.error('apple sign-in failed:', e && e.message);
      headers.set('Location', `/?auth_error=${taken ? 'apple_email_taken' : 'apple'}`);
    }
    return new Response(null, { status: 302, headers });
  }
  // The iPhone app's native sign-in. It mints a session from a JSON post, so it only answers this site's
  // own pages: a cross-site form can neither forge this Origin nor send JSON without a preflight.
  if (url.pathname === '/auth/apple/native' && request.method === 'POST' && apple.appleNativeEnabled(env)) {
    const isJson = (request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json');
    if (request.headers.get('Origin') !== url.origin || !isJson) throw new HttpError(403, 'Cross-site request refused.');
    let user;
    try {
      // A parse error can quote the body, which holds tokens, so it is replaced before anything is logged.
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('apple: bad request body');
      ({ user } = await apple.nativeSignIn(db, env, body, env.APPLE_FETCH || fetch));
    } catch (e) {
      if (e instanceof HttpError && e.message === 'apple_email_taken') throw e;
      console.error('apple sign-in failed:', e && e.message);
      throw new HttpError(401, "Apple sign-in didn't work. Try again.");
    }
    return json({ user }, 200, { 'Set-Cookie': await sessionCookie(db, user.id) });
  }
  return json({ error: 'Not found.' }, 404);
}

async function api(db, request, path, env) {
  const method = request.method;
  // The cookie is SameSite=Lax, which already keeps other sites from sending it on writes.
  // Checking Origin as well covers browsers that don't enforce that.
  if (method !== 'GET') {
    const origin = request.headers.get('Origin');
    if (origin && origin !== new URL(request.url).origin) throw new HttpError(403, 'Cross-site request refused.');
  }
  const binary = path === '/api/photos' && method === 'POST';
  const body = method === 'GET' || method === 'DELETE' || binary ? {} : await request.json().catch(() => { throw new HttpError(400, 'Send JSON.'); });

  if (path === '/api/signup' && method === 'POST') {
    const user = await signUp(db, body.email, body.password);
    return json({ user }, 201, { 'Set-Cookie': await sessionCookie(db, user.id) });
  }
  if (path === '/api/login' && method === 'POST') {
    const user = await checkPassword(db, body.email, body.password);
    return json({ user }, 200, { 'Set-Cookie': await sessionCookie(db, user.id) });
  }
  if (path === '/api/password/forgot' && method === 'POST') {
    await requestReset(db, env, body.email, new URL(request.url).origin);
    return json({ ok: true });
  }
  if (path === '/api/password/reset' && method === 'POST') {
    const user = await resetPassword(db, body.token, body.password);
    return json({ user }, 200, { 'Set-Cookie': await sessionCookie(db, user.id) });
  }
  if (path === '/api/logout' && method === 'POST') return json({ ok: true }, 200, { 'Set-Cookie': clearCookie() });

  const user = await sessionUser(db, request);
  if (path === '/api/state' && method === 'GET') {
    if (!user) return json({ signed_in: false, apple: apple.appleEnabled(env), apple_native: apple.appleNativeEnabled(env) });
    const state = await workouts.home(db, user.id);
    const last = await coach.latestReview(db, user.id);
    return json({ signed_in: true, user, ...state, health: await health.healthView(db, user.id), health_synced_at: await health.healthSyncedAt(db, user.id), review: { latest: last, ...coach.reviewStatus(state.profile, last, state.today) }, photo_storage: !!env.PHOTOS, claude: await oauth.connectorStatus(db, user.id), apple: apple.appleEnabled(env), apple_native: apple.appleNativeEnabled(env) });
  }
  if (!user) throw new HttpError(401, 'Sign in first.');
  const uid = user.id;

  if (path === '/api/claude/disconnect' && method === 'POST') { await oauth.disconnect(db, uid); return json({ claude: { connected: false } }); }
  if (path === '/api/account/delete' && method === 'POST') {
    if (body.confirm !== 'DELETE') throw new HttpError(400, 'Type DELETE to confirm.');
    await deleteAccount(db, env, uid, env.APPLE_FETCH || fetch);
    return json({ ok: true }, 200, { 'Set-Cookie': clearCookie() });
  }
  if (path === '/api/profile' && method === 'PUT') return json(await store.updateProfile(db, uid, body));
  if (path === '/api/goal' && method === 'PUT') return json(await store.setGoal(db, uid, body));
  if (path === '/api/weight' && method === 'POST') return json(await store.logWeight(db, uid, body));
  if (path.startsWith('/api/weight/') && method === 'DELETE') { await store.deleteWeight(db, uid, path.slice(12)); return json({ ok: true }); }
  if (path === '/api/health/sync' && method === 'POST') return json(await health.sync(db, uid, body));
  if (path === '/api/measurements' && method === 'POST') return json(await store.logMeasurements(db, uid, body));
  if (path === '/api/day' && method === 'POST') return json(await store.logDay(db, uid, body));
  if (path === '/api/history' && method === 'GET') return json(await store.history(db, uid, new URL(request.url).searchParams.get('days')));
  if (path === '/api/target' && method === 'POST') return json(await store.setTarget(db, uid, body, 'you'));
  if (path === '/api/target/revert' && method === 'POST') return json({ target: await store.revertTarget(db, uid) });
  if (path === '/api/targets' && method === 'GET') return json(await store.targetHistory(db, uid));
  if (path === '/api/health' && method === 'GET') return json(await coach.healthDays(db, uid));
  if (path === '/api/push/key' && method === 'GET') return json(await coach.pushKey(db));
  if (path === '/api/push/subscribe' && method === 'POST') return json(await coach.subscribe(db, uid, body));
  if (path === '/api/nudge' && method === 'GET') return json(await coach.latestNudge(db, uid));
  if (path === '/api/food' && method === 'GET') return json(await meals.foodState(db, uid));
  if (path === '/api/food/bought' && method === 'POST') return json(await meals.toggleBought(db, uid, body.index));
  if (path === '/api/food/refresh' && method === 'POST') return json(await meals.requestRefresh(db, uid));
  if (path === '/api/photos' && method === 'POST') return json(await photos.upload(db, env, uid, request), 201);
  if (path === '/api/photos/estimate' && method === 'POST') return json(await photos.saveAppEstimate(db, uid, body), 201);
  if (path === '/api/photos' && method === 'GET') return json(await photos.listPhotos(db, uid, new URL(request.url).searchParams.get('kind')));
  if (path.startsWith('/api/photo/') && method === 'GET') return photos.servePhoto(db, env, uid, path.slice(11));
  if (path.startsWith('/api/photo/') && method === 'DELETE') { await photos.deletePhoto(db, env, uid, path.slice(11)); return json({ ok: true }); }
  if (path === '/api/body' && method === 'GET') return json(await bodyShape.bodyModel(db, uid));
  if (path === '/api/body' && method === 'PUT') return json(await bodyShape.setOverrides(db, uid, body));
  if (path === '/api/onboarding' && method === 'POST') return json(await workouts.onboard(db, uid, body));
  if (path === '/api/plan' && method === 'GET') return json({ plan: workouts.planView(await workouts.getPlan(db, uid)) });
  if (path === '/api/plan/regenerate' && method === 'POST') return json({ plan: await workouts.generatePlan(db, uid, 'Rebuilt from your current profile') });
  if (path === '/api/workout/start' && method === 'POST') return json(await workouts.startWorkout(db, uid, body));
  if (path === '/api/workouts' && method === 'GET') return json(await workouts.workoutHistory(db, uid, new URL(request.url).searchParams.get('days')));
  const match = path.match(/^\/api\/workout\/([0-9a-f-]{36})\/(item|finish|cancel)$/);
  if (match && method === 'POST') {
    if (match[2] === 'item') return json(await workouts.updateItem(db, uid, match[1], body));
    if (match[2] === 'finish') return json(await workouts.finishWorkout(db, uid, match[1], body));
    await workouts.cancelWorkout(db, uid, match[1]);
    return json({ ok: true });
  }
  throw new HttpError(404, 'Not found.');
}

// Pages may only run their own scripts and talk to this site and Anthropic (for the user's own API key).
const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://api.anthropic.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://appleid.apple.com";
function withPageHeaders(res) {
  if (!(res.headers.get('Content-Type') || '').toLowerCase().startsWith('text/html')) return res;
  const out = new Response(res.body, res);
  out.headers.set('Content-Security-Policy', PAGE_CSP);
  out.headers.set('Referrer-Policy', 'no-referrer');
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    // Sign-in for Claude lives at /authorize, /token and /register. The /oauth/... spellings are kept as aliases.
    const signin = ['/authorize', '/token', '/register'].includes(path) ? path : path.startsWith('/oauth/') ? path.slice(6) : null;
    const dynamic = path.startsWith('/api/') || signin || path.startsWith('/.well-known/') || path === '/mcp' || path.startsWith('/auth/');
    if (!dynamic) return withPageHeaders(await env.ASSETS.fetch(request));
    try {
      await ensureSchema(env.DB);
      // Record every request Claude makes while connecting (method and path only), so a stalled sign-in can be traced.
      if (!path.startsWith('/api/')) await oauth.logStep(env.DB, 'hit', true, `${request.method} ${path} ${[...url.searchParams.keys()].join(',')} ua=${(request.headers.get('User-Agent') || '').slice(0, 50)}`);
      if (path === '/mcp') return await mcp(env.DB, request, url.origin, env);
      if (path.startsWith('/.well-known/oauth-authorization-server')) return oauth.metadata(url.origin);
      if (path.startsWith('/.well-known/oauth-protected-resource')) return oauth.resourceMetadata(url.origin);
      if (signin && request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'POST, OPTIONS' } });
      }
      if (signin === '/register' && request.method === 'POST') return await oauth.register(env.DB, request);
      if (signin === '/authorize' && (request.method === 'GET' || request.method === 'POST')) return await oauth.authorize(env.DB, request, env);
      // Some clients check that the sign-in page exists before opening it.
      if (signin === '/authorize' && request.method === 'HEAD') return new Response(null, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      if (signin === '/token' && request.method === 'POST') return await oauth.token(env.DB, request);
      if (path.startsWith('/auth/')) return await appleAuth(env.DB, request, url, env);
      if (path.startsWith('/api/')) return await api(env.DB, request, path, env);
      return json({ error: 'Not found.' }, 404);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong on the server.' }, 500);
    }
  },
  // Runs every 15 minutes (see wrangler.toml) to send any reminder whose time has come.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(ensureSchema(env.DB).then(() => coach.runNudges(env.DB)).catch((e) => console.error('nudges failed', e)));
  },
};
