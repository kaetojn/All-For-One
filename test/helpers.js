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
  // A small cookie jar: every cookie the Worker sets is sent back until it expires (Max-Age=0) or signOut().
  const jar = new Map();
  const call = async (method, path, body, headers = {}) => {
    const init = { method, headers: { ...headers }, redirect: 'manual' };
    if (jar.size && !headers.Authorization && !headers.Cookie) init.headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (body instanceof URLSearchParams) { init.body = body.toString(); init.headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
    else if (body !== undefined) { init.body = JSON.stringify(body); init.headers['Content-Type'] = 'application/json'; }
    const res = await worker.fetch(new Request(ORIGIN + path, init), env);
    for (const set of res.headers.getSetCookie()) {
      const [pair, ...attrs] = set.split(';');
      const name = pair.slice(0, pair.indexOf('='));
      if (attrs.some((a) => /^\s*max-age=0\s*$/i.test(a))) jar.delete(name); else jar.set(name, pair.slice(name.length + 1));
    }
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  return { call, env, signOut: () => jar.clear(), jar };
}
