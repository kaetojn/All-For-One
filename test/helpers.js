// Shared test setup: a fresh Worker with an in-memory database and a client that keeps the session cookie.
import worker from '../worker/index.js';
import { resetSchemaCache } from '../worker/schema.js';
import { resetKeyCache } from '../worker/auth.js';
import { fakeD1 } from './d1.js';

export const ORIGIN = 'https://app.test';

export function app(extraEnv = {}) {
  resetSchemaCache();
  resetKeyCache();
  const env = { DB: fakeD1(), ASSETS: { fetch: async () => new Response('asset') }, ...extraEnv };
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const init = { method, headers: { ...headers }, redirect: 'manual' };
    if (cookie && !headers.Authorization) init.headers.Cookie = cookie;
    if (body instanceof URLSearchParams) { init.body = body.toString(); init.headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
    else if (body !== undefined) { init.body = JSON.stringify(body); init.headers['Content-Type'] = 'application/json'; }
    const res = await worker.fetch(new Request(ORIGIN + path, init), env);
    const set = res.headers.get('Set-Cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  return { call, env, signOut: () => { cookie = ''; } };
}
