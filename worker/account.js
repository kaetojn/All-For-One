// Account deletion: removes a user and everything stored for them.
import { revoke, appleEnabled } from './apple.js';

// Every table with a user_id column. A test fails when a new one is missing here.
export const USER_TABLES = [
  'profiles', 'goals', 'weights', 'measurements', 'daily_logs', 'targets', 'oauth_codes', 'oauth_tokens',
  'workout_plans', 'workouts', 'reviews', 'health_days', 'push_subs', 'nudges_sent', 'meal_plans',
  'price_refresh', 'photos', 'user_prices', 'password_resets', 'apple_accounts',
  'health_workouts',
];

export async function deleteAccount(db, env, uid, send = fetch) {
  const apple = await db.prepare(`SELECT refresh_token FROM apple_accounts WHERE user_id = ?`).bind(uid).first();
  if (apple && apple.refresh_token && appleEnabled(env)) {
    try { await revoke(env, apple.refresh_token, send); } catch (e) { console.error('apple revoke failed:', e && e.message); }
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
