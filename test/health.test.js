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

// Outside workouts, relative to now so they land in today and in the 9-day matching window.
const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const outside = (uuid, from, to, kcal, activity = 'walking') => ({ uuid, activity, start: ago(from), end: ago(to), ...(kcal === undefined ? {} : { kcal }) });
const sync = (a, workouts) => a.call('POST', '/api/health/sync', { workouts });
const state = async (a) => (await a.call('GET', '/api/state')).data;
const dbWorkout = (a, id) => a.env.DB.prepare(`SELECT kcal, started_at FROM workouts WHERE id = ?`).bind(id).first();

// Puts the profile in a zone where it is about noon now, so "a few minutes ago" is always today and this week.
async function noon(a, uid) {
  const offset = 12 - new Date().getUTCHours();
  const zone = offset === 0 ? 'UTC' : offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`;
  await a.env.DB.prepare(`UPDATE profiles SET timezone = ? WHERE user_id = ?`).bind(zone, uid).run();
}

// An in-app session that began `minutes` ago, so recordings made during it overlap.
async function startedAgo(a, minutes) {
  const s = (await a.call('POST', '/api/workout/start', {})).data;
  await a.env.DB.prepare(`UPDATE workouts SET started_at = ? WHERE id = ?`).bind(ago(minutes), s.id).run();
  return s.id;
}

test('an outside walk counts toward the week and gets a stamp day', async () => {
  const a = app();
  await noon(a, await user(a));
  await sync(a, [outside('W1', 40, 10)]);
  const s = await state(a);
  assert.equal(s.workout.week.done, 1);
  assert.equal(s.card.days[s.today], 'w');
  const history = (await a.call('GET', '/api/workouts')).data;
  assert.ok(history.some((h) => h.source === 'health' && h.activity === 'walking' && h.minutes === 30));
});

test('short outside workouts are ignored', async () => {
  const a = app();
  await noon(a, await user(a));
  await sync(a, [outside('S1', 20, 11)]);
  const s = await state(a);
  assert.equal(s.workout.week.done, 0);
  assert.notEqual(s.card.days[s.today], 'w');
  assert.equal((await a.call('GET', '/api/workouts')).data.filter((h) => h.source === 'health').length, 0);
});

test('a Watch recording of an in-app session counts once, before and after Finish', async () => {
  const a = app();
  await noon(a, await user(a));
  const id = await startedAgo(a, 45);
  await sync(a, [outside('M1', 40, 5, 200, 'strength')]);
  assert.equal((await state(a)).workout.week.done, 0);
  const fin = (await a.call('POST', `/api/workout/${id}/finish`, {})).data;
  assert.equal(fin.week.done, 1);
  assert.equal((await state(a)).workout.week.done, 1);
  assert.equal((await dbWorkout(a, id)).kcal, 200);
  const history = (await a.call('GET', '/api/workouts')).data;
  assert.equal(history.length, 1);
  assert.equal(history[0].source, 'app');
});

test('a split recording attaches both halves', async () => {
  const a = app();
  await noon(a, await user(a));
  const id = await startedAgo(a, 60);
  await a.call('POST', `/api/workout/${id}/finish`, {});
  await a.env.DB.prepare(`UPDATE workouts SET finished_at = ? WHERE id = ?`).bind(ago(0), id).run();
  await sync(a, [outside('P1', 55, 35, 120), outside('P2', 30, 5, 80)]);
  assert.equal((await dbWorkout(a, id)).kcal, 200);
  assert.equal((await state(a)).workout.week.done, 1);
});

test('the largest overlap wins, and a tie goes to the earlier session', async () => {
  const a = app();
  const uid = await user(a);
  await noon(a, uid);
  const t = Date.now();
  const at = (minutes) => new Date(t - minutes * 60000).toISOString();
  const first = await startedAgo(a, 120);
  await a.call('POST', `/api/workout/${first}/finish`, {});
  await a.env.DB.prepare(`UPDATE workouts SET started_at = ?, finished_at = ? WHERE id = ?`).bind(at(120), at(60), first).run();
  const second = await startedAgo(a, 60);
  await a.env.DB.prepare(`UPDATE workouts SET started_at = ? WHERE id = ?`).bind(at(60), second).run();
  const matched = async (uuid) => (await a.env.DB.prepare(`SELECT matched_workout_id AS id FROM health_workouts WHERE user_id = ? AND uuid = ?`).bind(uid, uuid).first()).id;
  // 10 minutes with the first, 30 with the second.
  await a.call('POST', '/api/health/sync', { workouts: [{ uuid: 'T1', activity: 'walking', start: at(70), end: at(30) }] });
  assert.equal(await matched('T1'), second);
  // 5 minutes either side of the boundary: a tie.
  await a.call('POST', '/api/health/sync', { workouts: [{ uuid: 'T2', activity: 'walking', start: at(65), end: at(55) }] });
  assert.equal(await matched('T2'), first);
});

test('discarding an in-app workout frees its match', async () => {
  const a = app();
  await noon(a, await user(a));
  const id = await startedAgo(a, 45);
  await sync(a, [outside('D1', 40, 5, 200)]);
  assert.equal((await state(a)).workout.week.done, 0);
  await a.call('POST', `/api/workout/${id}/cancel`, {});
  assert.equal((await state(a)).workout.week.done, 1);
});

test('an in-app workout with no matches loses its calories', async () => {
  const a = app();
  await noon(a, await user(a));
  const id = await startedAgo(a, 45);
  await a.call('POST', `/api/workout/${id}/finish`, {});
  await a.env.DB.prepare(`UPDATE workouts SET kcal = 999 WHERE id = ?`).bind(id).run();
  await sync(a, []);
  assert.equal((await dbWorkout(a, id)).kcal, null);
});

test("outside workouts don't advance the plan", async () => {
  const a = app();
  await noon(a, await user(a));
  const before = (await state(a)).workout.next.day_index;
  await sync(a, [outside('N1', 40, 10)]);
  assert.equal((await state(a)).workout.next.day_index, before);
});

test("Claude's review brief includes the outside walk", async () => {
  const a = app();
  const uid = await user(a);
  await noon(a, uid);
  await sync(a, [outside('R1', 40, 10)]);
  const { reviewBrief } = await import('../worker/coach.js');
  const brief = await reviewBrief(a.env.DB, uid);
  assert.ok(brief.workouts.some((w) => w.source === 'health' && w.activity === 'walking'));
});

test('a recording of an 8.5 day old session stays matched after a sync', async () => {
  const a = app();
  const uid = await user(a);
  const t = Date.now();
  const at = (minutes) => new Date(t - 8.5 * 1440 * 60000 + minutes * 60000).toISOString();
  const id = (await a.call('POST', '/api/workout/start', {})).data.id;
  await a.call('POST', `/api/workout/${id}/finish`, {});
  await a.env.DB.prepare(`UPDATE workouts SET started_at = ?, finished_at = ?, date = ? WHERE id = ?`).bind(at(0), at(40), at(0).slice(0, 10), id).run();
  await a.call('POST', '/api/health/sync', { workouts: [{ uuid: 'O1', activity: 'strength', start: at(1), end: at(39) }] });
  await a.call('POST', '/api/health/sync', { days: [{ date: '2026-12-18', steps: 1 }] });
  const m = await a.env.DB.prepare(`SELECT matched_workout_id AS id FROM health_workouts WHERE user_id = ? AND uuid = 'O1'`).bind(uid).first();
  assert.equal(m.id, id);
  const history = (await a.call('GET', '/api/workouts?days=30')).data;
  assert.equal(history.length, 1);
});

// Dates relative to the profile's today, so the tests do not depend on the calendar.
const todayOf = async (a, uid) => {
  const { timezone } = await a.env.DB.prepare(`SELECT timezone FROM profiles WHERE user_id = ?`).bind(uid).first();
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
};
const daysBack = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') - n * DAY).toISOString().slice(0, 10);
const DAY = 86400000;

test('state.health shows today and the last 14 days after a sync, newest first', async () => {
  const a = app();
  const uid = await user(a);
  await noon(a, uid);
  const today = await todayOf(a, uid);
  const days = [0, 1, 3, 13, 14, 20].map((n) => ({ date: daysBack(today, n), steps: 1000 - n, active_kcal: 100 + n, exercise_minutes: n }));
  days.push({ date: daysBack(today, 2) });
  const sync = (await a.call('POST', '/api/health/sync', { days })).data;
  const { health } = await state(a);
  assert.deepEqual(sync.health, health);
  assert.ok(health.synced_at);
  assert.deepEqual(health.today, { steps: 1000, active_kcal: 100, exercise_minutes: 0 });
  assert.deepEqual(health.days.map((d) => d.date), [0, 1, 2, 3, 13].map((n) => daysBack(today, n)));
  assert.deepEqual(health.days[2], { date: daysBack(today, 2), steps: null, active_kcal: null, exercise_minutes: null });
});

test('state.health today is null when today has no row', async () => {
  const a = app();
  const uid = await user(a);
  await noon(a, uid);
  const today = await todayOf(a, uid);
  await a.call('POST', '/api/health/sync', { days: [{ date: daysBack(today, 1), steps: 5 }] });
  const { health } = await state(a);
  assert.equal(health.today, null);
  assert.equal(health.days.length, 1);
});

test('state.health is null before any sync', async () => {
  const a = app();
  await user(a);
  assert.equal((await state(a)).health, null);
});

test('state.health is null when the last sync is over 7 days old', async () => {
  const a = app();
  const uid = await user(a);
  await noon(a, uid);
  await a.call('POST', '/api/health/sync', { days: [{ date: await todayOf(a, uid), steps: 5 }] });
  assert.ok((await state(a)).health);
  const set = (days) => a.env.DB.prepare(`UPDATE profiles SET health_synced_at = ? WHERE user_id = ?`).bind(new Date(Date.now() - days * DAY).toISOString(), uid).run();
  await set(8);
  assert.equal((await state(a)).health, null);
  await set(6);
  assert.ok((await state(a)).health);
});

// The 9-day matching window, in minutes.
const WINDOW = 9 * 1440;

test("a session just inside the window keeps calories from a recording that started just outside it", async () => {
  const a = app();
  const uid = await user(a);
  const id = (await a.call('POST', '/api/workout/start', {})).data.id;
  await a.call('POST', `/api/workout/${id}/finish`, {});
  await a.env.DB.prepare(`UPDATE workouts SET started_at = ?, finished_at = ?, date = ? WHERE id = ?`).bind(ago(WINDOW - 10), ago(WINDOW - 50), ago(WINDOW - 10).slice(0, 10), id).run();
  await a.call('POST', '/api/health/sync', { workouts: [{ uuid: 'E1', activity: 'strength', start: ago(WINDOW + 1), end: ago(WINDOW - 45), kcal: 200 }] });
  // As left by a sync a day earlier, when both sides were inside the window.
  await a.env.DB.prepare(`UPDATE health_workouts SET matched_workout_id = ? WHERE user_id = ? AND uuid = 'E1'`).bind(id, uid).run();
  await a.env.DB.prepare(`UPDATE workouts SET kcal = 200 WHERE id = ?`).bind(id).run();
  await a.call('POST', '/api/health/sync', { days: [{ date: '2026-12-18', steps: 1 }] });
  assert.equal((await dbWorkout(a, id)).kcal, 200);
  const m = await a.env.DB.prepare(`SELECT matched_workout_id AS id FROM health_workouts WHERE user_id = ? AND uuid = 'E1'`).bind(uid).first();
  assert.equal(m.id, id);
});

test('a session that started before the window keeps its calories', async () => {
  const a = app();
  await user(a);
  const id = (await a.call('POST', '/api/workout/start', {})).data.id;
  await a.call('POST', `/api/workout/${id}/finish`, {});
  await a.env.DB.prepare(`UPDATE workouts SET started_at = ?, finished_at = ?, date = ?, kcal = 300 WHERE id = ?`).bind(ago(WINDOW + 10), ago(WINDOW - 30), ago(WINDOW + 10).slice(0, 10), id).run();
  await a.call('POST', '/api/health/sync', { days: [{ date: '2026-12-18', steps: 1 }] });
  assert.equal((await dbWorkout(a, id)).kcal, 300);
});

test('a session left running for days does not swallow later outside workouts', async () => {
  const a = app();
  const uid = await user(a);
  await noon(a, uid);
  const id = await startedAgo(a, 2 * 1440);
  await sync(a, [outside('Y1', 1440, 1400, 300, 'running')]);
  const matched = async () => (await a.env.DB.prepare(`SELECT matched_workout_id AS id FROM health_workouts WHERE user_id = ? AND uuid = 'Y1'`).bind(uid).first()).id;
  const counted = async () => (await a.call('GET', '/api/workouts')).data.some((h) => h.source === 'health' && h.activity === 'running');
  assert.equal(await matched(), null);
  assert.ok(await counted());
  await a.call('POST', `/api/workout/${id}/finish`, {});
  assert.equal(await matched(), null);
  assert.ok(await counted());
  assert.equal((await dbWorkout(a, id)).kcal, null);
});

const healthWeight = (a, uid, date) => a.env.DB.prepare(`SELECT kg, source FROM weights WHERE user_id = ? AND date = ?`).bind(uid, date).first();

test('a weight deleted in Health leaves the app', async () => {
  const a = app();
  const uid = await user(a);
  await noon(a, uid);
  const today = await todayOf(a, uid);
  const [d1, d2, old] = [daysBack(today, 3), daysBack(today, 2), daysBack(today, 40)];
  await a.call('POST', '/api/health/sync', { weights: [{ date: d1, kg: 82 }, { date: d2, kg: 81.5 }, { date: old, kg: 85 }] });
  const res = await a.call('POST', '/api/health/sync', { weights_from: daysBack(today, 30), weights: [{ date: d2, kg: 81.4 }] });
  assert.equal(res.status, 200);
  assert.equal(await healthWeight(a, uid, d1), null);
  assert.deepEqual({ ...(await healthWeight(a, uid, d2)) }, { kg: 81.4, source: 'health' });
  // Before weights_from: untouched.
  assert.deepEqual({ ...(await healthWeight(a, uid, old)) }, { kg: 85, source: 'health' });
});

test('a typed weight survives a Health sync that has no weight for its day', async () => {
  const a = app();
  const uid = await user(a);
  await noon(a, uid);
  const today = await todayOf(a, uid);
  const d = daysBack(today, 3);
  await a.call('POST', '/api/weight', { date: d, kg: 80 });
  await a.call('POST', '/api/health/sync', { weights_from: daysBack(today, 30), weights: [] });
  assert.deepEqual({ ...(await healthWeight(a, uid, d)) }, { kg: 80, source: 'manual' });
});

test("a sync without weights_from removes no weights", async () => {
  const a = app();
  const uid = await user(a);
  await noon(a, uid);
  const d = daysBack(await todayOf(a, uid), 3);
  await a.call('POST', '/api/health/sync', { weights: [{ date: d, kg: 82 }] });
  await a.call('POST', '/api/health/sync', { weights: [] });
  assert.ok(await healthWeight(a, uid, d));
});

test('weights_from must be a date, and one older than 400 days is clamped, not refused', async () => {
  const a = app();
  const uid = await user(a);
  await noon(a, uid);
  const today = await todayOf(a, uid);
  for (const weights_from of ['2026/12/01', 'yesterday', 20261201]) {
    const res = await a.call('POST', '/api/health/sync', { weights_from });
    assert.equal(res.status, 400, String(weights_from));
    assert.equal(res.data.error, REFUSED);
  }
  assert.equal((await a.call('POST', '/api/health/sync', { weights_from: daysBack(today, 365) })).status, 200);
  // A phone that last synced over a year ago must still get through, or its sync is stuck for good.
  // Health weights older than the clamp are left alone.
  const old = daysBack(today, 405);
  await a.env.DB.prepare(`INSERT INTO weights (user_id, date, kg, source) VALUES (?, ?, 80, 'health')`).bind(uid, old).run();
  assert.equal((await a.call('POST', '/api/health/sync', { weights_from: daysBack(today, 500), weights: [] })).status, 200);
  assert.ok(await a.env.DB.prepare(`SELECT 1 FROM weights WHERE user_id = ? AND date = ?`).bind(uid, old).first());
});

test("another user's Health sync never removes my weights", async () => {
  const a = app();
  const mine = await user(a);
  await noon(a, mine);
  const today = await todayOf(a, mine);
  const d = daysBack(today, 3);
  await a.call('POST', '/api/health/sync', { weights: [{ date: d, kg: 82 }] });
  a.signOut();
  await user(a, 'you@example.com');
  await a.call('POST', '/api/health/sync', { weights_from: daysBack(today, 30), weights: [] });
  assert.ok(await healthWeight(a, mine, d));
});

test('signed-in state has health_synced_at even when the Health card is stale', async () => {
  const a = app();
  const uid = await user(a);
  assert.equal((await state(a)).health_synced_at, null);
  await a.call('POST', '/api/health/sync', { days: [{ date: '2026-12-18', steps: 5 }] });
  const old = new Date(Date.now() - 10 * DAY).toISOString();
  await a.env.DB.prepare(`UPDATE profiles SET health_synced_at = ? WHERE user_id = ?`).bind(old, uid).run();
  const s = await state(a);
  assert.equal(s.health, null);
  assert.equal(s.health_synced_at, old);
});

test("Claude's health days include exercise minutes", async () => {
  const a = app();
  const uid = await user(a);
  await noon(a, uid);
  const today = await todayOf(a, uid);
  await a.call('POST', '/api/health/sync', { days: [{ date: today, steps: 5, exercise_minutes: 33 }] });
  const days = (await a.call('GET', '/api/health')).data;
  assert.equal(days[0].exercise_minutes, 33);
});
