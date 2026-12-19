// Account deletion: removes a user and everything stored for them.
import { revoke, appleEnabled, appleNativeEnabled } from './apple.js';

// Every table with a user_id column. A test fails when a new one is missing here.
export const USER_TABLES = [
  'profiles', 'goals', 'weights', 'measurements', 'daily_logs', 'targets', 'oauth_codes', 'oauth_tokens',
  'workout_plans', 'workouts', 'reviews', 'health_days', 'push_subs', 'nudges_sent', 'meal_plans',
  'price_refresh', 'photos', 'user_prices', 'password_resets', 'apple_accounts',
  'health_workouts',
];

export async function deleteAccount(db, env, uid, send = fetch) {
  const apple = await db.prepare(`SELECT refresh_token, client_id FROM apple_accounts WHERE user_id = ?`).bind(uid).first();
  // Revoke with the client the token was issued to (null: the web Services ID), when that flow is set up.
  const web = !!apple && (!apple.client_id || apple.client_id === env.APPLE_SERVICES_ID);
  const configured = web ? appleEnabled(env) : appleNativeEnabled(env);
  if (apple && apple.refresh_token && configured) {
    try { await revoke(env, apple.refresh_token, apple.client_id || null, send); } catch (e) { console.error('apple revoke failed:', e && e.message); }
  }
  if (env.PHOTOS) {
    const prefix = `${uid}/`;
    let cursor;
    do {
      const page = await env.PHOTOS.list({ prefix, cursor });
      for (const o of page.objects) await env.PHOTOS.delete(o.key);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  const statements = [db.prepare(`DELETE FROM workout_items WHERE workout_id IN (SELECT id FROM workouts WHERE user_id = ?)`).bind(uid)];
  for (const table of USER_TABLES) statements.push(db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(uid));
  statements.push(db.prepare(`DELETE FROM users WHERE id = ?`).bind(uid));
  await db.batch(statements);
}
