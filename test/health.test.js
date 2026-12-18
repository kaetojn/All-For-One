import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app } from './helpers.js';

const ANSWERS = { fitness_level: 'beginner', primary_goal: 'fat_loss', minutes: 30, days_per_week: 3, equipment: ['dumbbell'], sex: 'male', birth_year: 1990, height_cm: 180, weight_kg: 90 };
const REFUSED = 'That Health data could not be saved. Update the app and try again.';

async function user(a, email = 'me@example.com') {
  const res = await a.call('POST', '/api/signup', { email, password: 'correct horse battery' });
  await a.call('POST', '/api/onboarding', ANSWERS);
  return res.data.user?.id ?? res.data.id;
}

const count = async (a, table, uid, extra = '') =>
  (await a.env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ? ${extra}`).bind(uid).first()).n;

const payload = () => ({
  days: [
    { date: '2026-12-17', steps: 9000, active_kcal: 400, exercise_minutes: 30 },
    { date: '2026-12-18', steps: 8421, active_kcal: 512, exercise_minutes: 34 },
  ],
  weights: [{ date: '2026-12-16', kg: 82.4 }],
  workouts: [
    { uuid: 'A1', activity: 'walking', start: '2026-12-18T07:02:00Z', end: '2026-12-18T07:41:00Z', kcal: 160 },
    { uuid: 'B2', activity: 'running', start: '2026-12-17T18:00:00Z', end: '2026-12-17T18:30:00Z' },
  ],
});

test('health sync stores days, weights and workouts, and is idempotent', async () => {
  const a = app();
  const uid = await user(a);
  for (let i = 0; i < 2; i++) {
    const res = await a.call('POST', '/api/health/sync', payload());
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
  }
  assert.equal(await count(a, 'health_days', uid), 2);
  assert.equal(await count(a, 'health_days', uid, 'AND exercise_minutes IS NOT NULL'), 2);
  assert.equal(await count(a, 'health_workouts', uid), 2);
  const w = await a.env.DB.prepare(`SELECT kg, source FROM weights WHERE user_id = ? AND date = '2026-12-16'`).bind(uid).first();
  assert.deepEqual({ ...w }, { kg: 82.4, source: 'health' });
  const row = await a.env.DB.prepare(`SELECT minutes, date, kcal FROM health_workouts WHERE user_id = ? AND uuid = 'A1'`).bind(uid).first();
  assert.deepEqual({ ...row }, { minutes: 39, date: '2026-12-18', kcal: 160 });
  const profile = await a.env.DB.prepare(`SELECT health_synced_at FROM profiles WHERE user_id = ?`).bind(uid).first();
  assert.ok(profile.health_synced_at);
});

test('a missing number keeps the stored one', async () => {
  const a = app();
  const uid = await user(a);
  await a.call('POST', '/api/health/sync', payload());
  await a.call('POST', '/api/health/sync', { days: [{ date: '2026-12-18', steps: 9000 }] });
  const d = await a.env.DB.prepare(`SELECT steps, active_kcal, exercise_minutes FROM health_days WHERE user_id = ? AND date = '2026-12-18'`).bind(uid).first();
  assert.deepEqual({ ...d }, { steps: 9000, active_kcal: 512, exercise_minutes: 34 });
});

test('a workout date follows the profile timezone', async () => {
  const a = app();
  const uid = await user(a);
  await a.call('PUT', '/api/profile', { timezone: 'America/Toronto' });
  await a.call('POST', '/api/health/sync', { workouts: [{ uuid: 'L1', activity: 'walking', start: '2026-12-19T03:00:00Z', end: '2026-12-19T03:30:00Z' }] });
  const row = await a.env.DB.prepare(`SELECT date FROM health_workouts WHERE user_id = ? AND uuid = 'L1'`).bind(uid).first();
  assert.equal(row.date, '2026-12-18');
});

test('a typed weight wins over Health, and comes back when deleted', async () => {
  const a = app();
  const uid = await user(a);
  const weight = async () => ({ ...(await a.env.DB.prepare(`SELECT kg, source FROM weights WHERE user_id = ? AND date = '2026-12-10'`).bind(uid).first()) });
  await a.call('POST', '/api/weight', { date: '2026-12-10', kg: 80 });
  await a.call('POST', '/api/health/sync', { weights: [{ date: '2026-12-10', kg: 82 }] });
  assert.deepEqual(await weight(), { kg: 80, source: 'manual' });
  await a.call('DELETE', '/api/weight/2026-12-10');
  await a.call('POST', '/api/health/sync', { weights: [{ date: '2026-12-10', kg: 82 }] });
  assert.deepEqual(await weight(), { kg: 82, source: 'health' });
  await a.call('POST', '/api/weight', { date: '2026-12-10', kg: 79 });
  assert.deepEqual(await weight(), { kg: 79, source: 'manual' });
});

test('deleted workouts are removed', async () => {
  const a = app();
  const uid = await user(a);
  await a.call('POST', '/api/health/sync', payload());
  const res = await a.call('POST', '/api/health/sync', { deleted_workouts: ['A1', 'never-seen'] });
  assert.equal(res.status, 200);
  assert.equal(await count(a, 'health_workouts', uid), 1);
});

test('bad payloads are refused', async () => {
  const a = app();
  const uid = await user(a);
  const good = { uuid: 'X', activity: 'walking', start: '2026-12-18T07:00:00Z', end: '2026-12-18T07:30:00Z' };
  const bad = [
    { days: [{ date: '18/12/2026', steps: 1 }] },
    { weights: [{ date: '2026-12-18', kg: 5 }] },
    { workouts: [{ ...good, end: '2026-12-18T06:00:00Z' }] },
    { workouts: [{ ...good, end: '2026-12-19T07:01:00Z' }] },
    { workouts: [{ ...good, activity: 'Run!' }] },
    { days: Array.from({ length: 401 }, () => ({ date: '2026-12-18' })) },
    { workouts: [{ ...good, start: 'Dec 18 2026' }] },
    { days: 'nope' },
  ];
  for (const body of bad) {
    const res = await a.call('POST', '/api/health/sync', body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal(res.data.error, REFUSED);
  }
  // A refused payload saves nothing, even the good parts.
  await a.call('POST', '/api/health/sync', { days: [{ date: '2026-12-18', steps: 5 }], weights: [{ date: '2026-12-18', kg: 5 }] });
  assert.equal(await count(a, 'health_days', uid), 0);
});

test('health sync needs a signed-in user', async () => {
  const a = app();
  assert.equal((await a.call('POST', '/api/health/sync', {})).status, 401);
});

test("another user's sync never touches mine", async () => {
  const a = app();
  const mine = await user(a);
  await a.call('POST', '/api/health/sync', payload());
  a.signOut();
  const theirs = await user(a, 'you@example.com');
  await a.call('POST', '/api/health/sync', { ...payload(), workouts: [{ uuid: 'A1', activity: 'cycling', start: '2026-12-18T09:00:00Z', end: '2026-12-18T10:00:00Z' }], deleted_workouts: ['B2'] });
  assert.equal(await count(a, 'health_days', mine), 2);
  assert.equal(await count(a, 'health_workouts', mine), 2);
  assert.equal(await count(a, 'health_workouts', theirs), 1);
  const a1 = await a.env.DB.prepare(`SELECT activity FROM health_workouts WHERE user_id = ? AND uuid = 'A1'`).bind(mine).first();
  assert.equal(a1.activity, 'walking');
});

test('400 weights save in one sync with a bounded number of queries', async () => {
  const a = app();
  const uid = await user(a);
  const weights = Array.from({ length: 400 }, (_, i) => ({ date: new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10), kg: 80 + (i % 10) / 10 }));
  let prepared = 0;
  const prepare = a.env.DB.prepare;
  a.env.DB.prepare = (sql) => { prepared++; return prepare(sql); };
  const res = await a.call('POST', '/api/health/sync', { weights });
  a.env.DB.prepare = prepare;
  assert.equal(res.status, 200);
  assert.equal(await count(a, 'weights', uid, `AND source = 'health'`), 400);
  assert.ok(prepared < 450, `${prepared} statements prepared`);
});
