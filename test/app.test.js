import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { navyBodyFat, plan, weightForBodyFat } from '../worker/calc.js';
import { app, ORIGIN } from './helpers.js';

async function owner(a) {
  await a.call('POST', '/api/signup', { email: 'me@example.com', password: 'correct horse battery' });
  await a.call('PUT', '/api/profile', { sex: 'male', birth_year: 1990, height_cm: 180, activity: 'light' });
}

test('navy body fat matches a worked example', () => {
  // 180 cm man, 90 cm waist, 38 cm neck: about 19%.
  const pct = navyBodyFat({ sex: 'male', height_cm: 180, neck: 38, waist: 90 });
  assert.ok(pct > 18 && pct < 20, String(pct));
  assert.equal(navyBodyFat({ sex: 'female', height_cm: 165, neck: 33, waist: 75 }), null, 'women need hips');
  assert.ok(navyBodyFat({ sex: 'female', height_cm: 165, neck: 33, waist: 75, hips: 100 }) > 20);
});

test('a body-fat goal becomes a weight by keeping lean mass', () => {
  assert.equal(weightForBodyFat(90, 20, 15), 84.7);
});

test('an aggressive plan is allowed but comes with warnings and a safer option', () => {
  const profile = { sex: 'male', birth_year: 1990, height_cm: 180, activity: 'light' };
  const p = plan({ profile, weight_kg: 90, body_fat: 25, goal: { target_weight_kg: 75, target_date: '2026-12-31' }, today: '2026-11-15' });
  assert.equal(p.ready, true);
  assert.ok(p.calories < 1500);
  assert.deepEqual(p.warnings.map((w) => w.code).sort(), ['too_fast', 'too_low']);
  assert.ok(p.safer.calories >= 1500);
  assert.ok(p.safer.target_date > '2026-12-31');
  const gentle = plan({ profile, weight_kg: 90, body_fat: 25, goal: { target_weight_kg: 85, target_date: '2027-03-15' }, today: '2026-11-15' });
  assert.deepEqual(gentle.warnings, []);
  assert.ok(gentle.calories < gentle.maintenance);
});

test('anyone can sign up; a taken email is refused', async () => {
  const a = app();
  assert.equal((await a.call('GET', '/api/state')).data.can_sign_up, undefined);
  assert.equal((await a.call('POST', '/api/signup', { email: 'me@example.com', password: 'short' })).status, 400);
  assert.equal((await a.call('POST', '/api/signup', { email: 'me@example.com', password: 'correct horse battery' })).status, 201);
  assert.equal((await a.call('GET', '/api/state')).data.signed_in, true);
  a.signOut();
  assert.equal((await a.call('POST', '/api/signup', { email: 'other@example.com', password: 'another password' })).status, 201);
  a.signOut();
  const dup = await a.call('POST', '/api/signup', { email: 'ME@example.com', password: 'correct horse battery' });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.error, 'An account with this email already exists. Sign in instead.');
  a.signOut();
  const state = (await a.call('GET', '/api/state')).data;
  assert.equal(state.signed_in, false);
  assert.equal('can_sign_up' in state, false);
  assert.equal((await a.call('GET', '/api/history')).status, 401);
  assert.equal((await a.call('POST', '/api/login', { email: 'me@example.com', password: 'wrong password!' })).status, 401);
  assert.equal((await a.call('POST', '/api/login', { email: 'ME@example.com', password: 'correct horse battery' })).status, 200);
  assert.equal((await a.call('GET', '/api/history')).status, 200);
});

test('two users never see each other\'s data', async () => {
  const meals = await import('../worker/meals.js');
  const a = app();
  const db = a.env.DB;
  const files = new Map();
  a.env.PHOTOS = { put: async (k, v, o) => files.set(k, { v, o }), get: async (k) => (files.has(k) ? { body: files.get(k).v, httpMetadata: files.get(k).o.httpMetadata, arrayBuffer: async () => files.get(k).v } : null), delete: async (k) => files.delete(k) };
  await a.call('POST', '/api/signup', { email: 'a@example.com', password: 'correct horse battery' });
  await a.call('PUT', '/api/profile', { sex: 'male', birth_year: 1990, height_cm: 180, activity: 'light', store: 'Metro' });
  assert.equal((await a.call('POST', '/api/weight', { kg: 80 })).status, 200);
  assert.equal((await a.call('POST', '/api/day', { calories: 2000, protein_g: 120 })).status, 200);
  const uidA = (await db.prepare(`SELECT id FROM users WHERE email = 'a@example.com'`).first()).id;
  const photos = await import('../worker/photos.js');
  await photos.upload(db, a.env, uidA, new Request('https://app.test/api/photos?kind=body&pose=front', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: new Uint8Array(10) }));
  assert.equal((await photos.listPhotos(db, uidA, 'body')).length, 1);
  a.signOut();
  await a.call('POST', '/api/signup', { email: 'b@example.com', password: 'another password' });
  await a.call('PUT', '/api/profile', { sex: 'female', birth_year: 1992, height_cm: 165, activity: 'light', store: 'Metro' });
  await meals.setPrices(db, uidA, { chain: 'Metro', prices: [{ chain: 'Metro', item: 'eggs', price: 4 }] });
  assert.equal((await a.call('GET', '/api/state')).data.latest.weight, null);
  const hist = (await a.call('GET', '/api/history?days=30')).data;
  assert.deepEqual(hist.weights, []);
  assert.deepEqual(hist.days, []);
  assert.deepEqual((await a.call('GET', '/api/photos')).data, []);
  assert.equal((await a.call('GET', '/api/food')).data.prices.items, 0);
  assert.equal((await meals.getPrices(db, uidA, 'Metro')).length, 1);
});

test('a forged session cookie is refused', async () => {
  const a = app();
  await owner(a);
  const forged = Buffer.from(JSON.stringify({ uid: 'x', exp: Date.now() + 1e9 })).toString('base64url') + '.AAAA';
  const res = await a.call('GET', '/api/history', undefined, { Cookie: `afo_session=${forged}`, Authorization: 'none' });
  assert.equal(res.status, 401);
});

test('cross-site writes are refused', async () => {
  const a = app();
  await owner(a);
  assert.equal((await a.call('POST', '/api/weight', { kg: 80 }, { Origin: 'https://evil.test' })).status, 403);
});

test('tracking: weight, measurements, day log, goal and target flow into the overview', async () => {
  const a = app();
  await owner(a);
  // Ten days ago: inside the 30-day history window below, whatever today is.
  const earlier = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  assert.equal((await a.call('POST', '/api/weight', { kg: 5 })).status, 400);
  assert.equal((await a.call('POST', '/api/weight', { kg: 90, date: earlier })).status, 200);
  await a.call('POST', '/api/weight', { kg: 89.2 });
  assert.equal((await a.call('POST', '/api/measurements', { values: { elbow: 30 } })).status, 400);
  await a.call('POST', '/api/measurements', { date: earlier, values: { neck: 38, waist: 95 } });
  await a.call('POST', '/api/measurements', { values: { waist: 93 } }); // neck carries forward
  await a.call('POST', '/api/day', { calories: 2100, target_met: true });
  await a.call('POST', '/api/day', { protein_g: 150 }); // keeps calories
  const future = new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10);
  assert.equal((await a.call('PUT', '/api/goal', { target_date: '2020-01-01', target_body_fat: 15 })).status, 400);
  assert.equal((await a.call('PUT', '/api/goal', { target_date: future })).status, 400);
  const goal = await a.call('PUT', '/api/goal', { target_date: future, target_body_fat: 15, target_areas: ['waist', 'abs', 'nonsense'] });
  assert.deepEqual(goal.data.target_areas, ['waist', 'abs']);

  const s = (await a.call('GET', '/api/state')).data;
  assert.equal(s.latest.weight.kg, 89.2);
  assert.equal(s.latest.measurements.neck, 38);
  assert.equal(s.latest.measurements.waist, 93);
  assert.ok(s.latest.body_fat.pct > 15);
  assert.deepEqual(s.today_log, { calories: 2100, protein_g: 150, target_met: true, note: null });
  assert.equal(s.suggested.ready, true);
  assert.ok(s.suggested.target_weight_kg < 89.2);
  assert.ok(s.suggested.calories < s.suggested.maintenance);
  assert.equal(s.target, null);

  await a.call('POST', '/api/target', { calories: 2200, protein_g: 160, reason: 'Start' });
  await a.call('POST', '/api/target', { calories: 2000, reason: 'Tighter' });
  assert.equal((await a.call('GET', '/api/state')).data.target.calories, 2000);
  assert.equal((await a.call('POST', '/api/target/revert', {})).data.target.calories, 2200);
  const h = (await a.call('GET', '/api/history?days=30')).data;
  assert.equal(h.weights.length, 2);
  assert.equal(h.body_fat.length, 2);
  assert.equal(h.days.length, 1);
});

async function connect(a) {
  const reg = await a.call('POST', '/register', { client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] });
  assert.equal(reg.status, 201);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const params = { client_id: reg.data.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz' };
  return { reg, verifier, params };
}

test('claude connector: discovery, sign-in, tokens and tools', async () => {
  const a = app();
  await owner(a);
  a.signOut();

  const unauth = await a.call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get('WWW-Authenticate'), /resource_metadata="https:\/\/app\.test\/\.well-known\/oauth-protected-resource"/);
  assert.equal((await a.call('GET', '/.well-known/oauth-protected-resource/mcp')).data.resource, ORIGIN + '/mcp');
  assert.equal((await a.call('GET', '/.well-known/oauth-authorization-server')).data.token_endpoint, ORIGIN + '/token');
  assert.equal((await a.call('GET', '/authorize?client_id=nope')).status, 400, 'the short path reaches the sign-in page, not the app');

  const { verifier, params } = await connect(a);
  const pageRes = await a.call('GET', '/oauth/authorize?' + new URLSearchParams(params));
  assert.equal(pageRes.status, 200);
  assert.match(pageRes.data, /name="password"/);

  const bad = await a.call('POST', '/oauth/authorize', new URLSearchParams({ ...params, decision: 'allow', email: 'me@example.com', password: 'nope nope nope' }));
  assert.equal(bad.status, 401);
  const denied = await a.call('POST', '/oauth/authorize', new URLSearchParams({ ...params, decision: 'deny' }));
  assert.match(denied.headers.get('Location'), /error=access_denied/);

  const ok = await a.call('POST', '/oauth/authorize', new URLSearchParams({ ...params, decision: 'allow', email: 'me@example.com', password: 'correct horse battery' }));
  assert.equal(ok.status, 302);
  const back = new URL(ok.headers.get('Location'));
  assert.equal(back.searchParams.get('state'), 'xyz');
  const code = back.searchParams.get('code');

  const exchange = (v) => a.call('POST', '/oauth/token', new URLSearchParams({ grant_type: 'authorization_code', code, client_id: params.client_id, redirect_uri: params.redirect_uri, code_verifier: v }));
  assert.equal((await exchange('wrong-verifier')).status, 400);
  assert.equal((await exchange(verifier)).status, 400, 'a code is single use, even after a failed attempt');

  // Go round again for a fresh code.
  const ok2 = await a.call('POST', '/oauth/authorize', new URLSearchParams({ ...params, decision: 'allow' })); // session cookie from the first sign-in
  const code2 = new URL(ok2.headers.get('Location')).searchParams.get('code');
  assert.equal((await a.call('GET', '/api/state')).data.claude.connected, false, 'not connected until the token exchange');
  const tokens = await a.call('POST', '/oauth/token', new URLSearchParams({ grant_type: 'authorization_code', code: code2, client_id: params.client_id, redirect_uri: params.redirect_uri, code_verifier: verifier }));
  assert.equal(tokens.status, 200);
  assert.equal((await a.call('GET', '/api/state')).data.claude.connected, true);
  const auth = { Authorization: `Bearer ${tokens.data.access_token}` };
  const rpc = (method, p, id = 1) => a.call('POST', '/mcp', { jsonrpc: '2.0', id, method, params: p }, auth);

  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.data.result.protocolVersion, '2025-06-18');
  assert.equal((await a.call('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, auth)).status, 202);
  const list = await rpc('tools/list');
  assert.ok(list.data.result.tools.length >= 8);
  assert.ok(list.data.result.tools.every((t) => t.inputSchema.type === 'object'));

  const logged = await rpc('tools/call', { name: 'log_weight', arguments: { kg: 88.4 } });
  assert.equal(JSON.parse(logged.data.result.content[0].text).kg, 88.4);
  const invalid = await rpc('tools/call', { name: 'log_weight', arguments: { kg: 1 } });
  assert.equal(invalid.data.result.isError, true);
  await rpc('tools/call', { name: 'set_calorie_target', arguments: { calories: 2050, reason: 'Weekly review: on pace.' } });
  const over = JSON.parse((await rpc('tools/call', { name: 'get_overview', arguments: {} })).data.result.content[0].text);
  assert.equal(over.latest.weight.kg, 88.4);
  assert.equal(over.target.set_by, 'claude');
  assert.equal((await rpc('nope')).data.error.code, -32601);

  const refreshed = await a.call('POST', '/oauth/token', new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.data.refresh_token, client_id: params.client_id }));
  assert.equal(refreshed.status, 200);
  const reused = await a.call('POST', '/oauth/token', new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.data.refresh_token }));
  assert.equal(reused.status, 400, 'refresh tokens rotate');
  assert.equal((await a.call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: 'Bearer made-up' })).status, 401);

  const off = await a.call('POST', '/api/claude/disconnect', {});
  assert.deepEqual(off.data, { claude: { connected: false } });
  assert.equal((await a.call('GET', '/api/state')).data.claude.connected, false);
  assert.equal((await rpc('tools/list')).status, 401, 'a token Claude still holds is refused after disconnect');
});

test('authorize refuses unregistered apps and mismatched return addresses', async () => {
  const a = app();
  await owner(a);
  const { params } = await connect(a);
  assert.equal((await a.call('GET', '/oauth/authorize?' + new URLSearchParams({ ...params, client_id: 'unknown' }))).status, 400);
  assert.equal((await a.call('GET', '/oauth/authorize?' + new URLSearchParams({ ...params, redirect_uri: 'https://evil.test/cb' }))).status, 400);
  assert.equal((await a.call('POST', '/oauth/register', { redirect_uris: ['javascript:alert(1)'] })).status, 400);
});

test('everything else is served from the static assets', async () => {
  const a = app();
  assert.equal((await a.call('GET', '/')).data, 'asset');
});

const ANSWERS = { fitness_level: 'beginner', primary_goal: 'fat_loss', minutes: 30, days_per_week: 3, equipment: ['dumbbell'], sex: 'male', birth_year: 1990, height_cm: 180, weight_kg: 90 };

test('onboarding builds a plan and the workout loop prefills from last time', async () => {
  const a = app();
  await a.call('POST', '/api/signup', { email: 'me@example.com', password: 'correct horse battery' });
  assert.equal((await a.call('POST', '/api/onboarding', { ...ANSWERS, sex: undefined })).status, 400);
  const home = (await a.call('POST', '/api/onboarding', ANSWERS)).data;
  assert.ok(home.profile.onboarded_at);
  assert.deepEqual(home.profile.equipment, ['dumbbell']);
  assert.equal(home.latest.weight.kg, 90);
  assert.equal(home.streak.days, 1, 'the weigh-in counts as a check-in');
  assert.equal(home.streak.stage, 'ember');
  assert.deepEqual(home.workout.week, { done: 0, goal: 3 });
  assert.equal(home.workout.next.day_index, 0);
  assert.ok(home.workout.next.exercises.length >= 3);
  assert.ok(home.workout.next.exercises.every((x) => x.name && ['body only', 'dumbbell'].includes(x.equipment)));
  assert.equal(home.unlocks.trends, true, 'everything is open from day one');

  const s = (await a.call('POST', '/api/workout/start', {})).data;
  assert.equal(s.status, 'active');
  assert.equal((await a.call('POST', '/api/workout/start', {})).data.id, s.id, 'starting again resumes');
  await a.call('POST', `/api/workout/${s.id}/item`, { position: 0, done: true, weight_kg: 12.5, reps: 14 });
  const after = (await a.call('POST', `/api/workout/${s.id}/item`, { position: 1, done: true })).data;
  assert.equal(after.items[0].weight_kg, 12.5);
  assert.equal((await a.call('POST', `/api/workout/${s.id}/item`, { position: 15, done: true })).status, 404);
  const fin = (await a.call('POST', `/api/workout/${s.id}/finish`, { effort: 7, feeling: 'strong' })).data;
  assert.equal(fin.win, 'First workout of the week. You showed up.');
  assert.match(fin.effort_meaning, /sustainable/);

  const state = (await a.call('GET', '/api/state')).data;
  assert.equal(state.workout.week.done, 1);
  assert.equal(state.workout.done_today.day_name, s.day_name);
  assert.equal(state.workout.next.day_index, 1, 'the plan moves on to the next day');

  // Jump back to the first day: last time's weight and reps come pre-filled.
  const again = (await a.call('POST', '/api/workout/start', { day_index: 0 })).data;
  assert.equal(again.items[0].weight_kg, 12.5);
  assert.equal(again.items[0].reps, 14);
  assert.equal((await a.call('POST', `/api/workout/${again.id}/cancel`, {})).status, 200);
  assert.equal((await a.call('GET', '/api/state')).data.workout.active, null);
  assert.equal((await a.call('GET', '/api/workouts')).data.length, 1);
  assert.equal((await a.call('POST', '/api/workout/00000000-0000-0000-0000-000000000000/finish', {})).status, 404);

  assert.equal((await a.call('GET', '/api/state')).data.unlocks.fine_tuning, true);
});

test('win messages and plans', async () => {
  const { winMessage } = await import('../worker/workouts.js');
  const { buildPlan, BY_ID } = await import('../worker/planner.js');
  assert.equal(winMessage(0, 4), 'Saved to last week. This week starts fresh.');
  assert.equal(winMessage(1, 4), 'First workout of the week. You showed up.');
  assert.equal(winMessage(3, 5), "3rd workout this week. You're locked in.");
  assert.equal(winMessage(2, 5), "2nd workout this week. You're locked in.");
  assert.equal(winMessage(3, 3), "That's all 3 for the week. Goal hit.");
  assert.equal(winMessage(4, 3), 'Bonus session. Above and beyond.');
  for (const days of [1, 2, 3, 4, 5, 6, 7]) {
    const plan = buildPlan({ days_per_week: days, minutes: 45, fitness_level: 'beginner', primary_goal: 'consistency', equipment: [] }, ['abs']);
    assert.equal(plan.days.length, days);
    for (const d of plan.days) {
      assert.ok(d.exercises.length >= 3, `${d.name} is too short`);
      assert.equal(new Set(d.exercises.map((x) => x.exercise_id)).size, d.exercises.length, 'no repeats within a day');
      for (const x of d.exercises) {
        const e = BY_ID.get(x.exercise_id);
        assert.equal(e.equipment, 'body only');
        assert.equal(e.level, 'beginner');
        assert.doesNotMatch(e.name, /chin|pull-?up/i, 'no bar, no pull-ups');
      }
    }
  }
});

test('claude can read and replace the workout plan', async () => {
  const a = app();
  await a.call('POST', '/api/signup', { email: 'me@example.com', password: 'correct horse battery' });
  await a.call('POST', '/api/onboarding', ANSWERS);
  const { verifier, params } = await connect(a);
  const ok = await a.call('POST', '/oauth/authorize', new URLSearchParams({ ...params, decision: 'allow' }));
  const code = new URL(ok.headers.get('Location')).searchParams.get('code');
  const tokens = await a.call('POST', '/oauth/token', new URLSearchParams({ grant_type: 'authorization_code', code, client_id: params.client_id, redirect_uri: params.redirect_uri, code_verifier: verifier }));
  const tool = async (name, args = {}) => {
    const res = await a.call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { Authorization: `Bearer ${tokens.data.access_token}` });
    const text = res.data.result.content[0].text;
    return res.data.result.isError ? { error: text } : JSON.parse(text);
  };
  assert.equal((await tool('get_workout_plan')).set_by, 'app');
  const found = await tool('search_exercises', { muscle: 'chest', equipment: 'dumbbell', limit: 3 });
  assert.equal(found.length, 3);
  assert.ok(found.every((e) => e.equipment === 'dumbbell'));
  assert.match((await tool('set_workout_plan', { days: [{ name: 'A', exercises: [{ exercise_id: 'made-up' }] }], reason: 'x' })).error, /Unknown exercise/);
  const plan = await tool('set_workout_plan', { days: [{ name: 'Chest day', exercises: found.map((e) => ({ exercise_id: e.id, sets: 3, reps: 10 })) }], reason: 'More chest work, as you asked.' });
  assert.equal(plan.set_by, 'claude');
  assert.equal(plan.days[0].exercises[0].name, found[0].name);
  const over = await tool('get_overview');
  assert.equal(over.workout.next.name, 'Chest day');
  assert.equal(over.profile.days_per_week, 3);
  assert.deepEqual(await tool('get_workouts'), []);
  assert.deepEqual((await tool('update_profile', { equipment: ['dumbbell', 'bands'] })).equipment, ['dumbbell', 'bands']);
});

async function ready() {
  const a = app();
  await a.call('POST', '/api/signup', { email: 'me@example.com', password: 'correct horse battery' });
  await a.call('POST', '/api/onboarding', ANSWERS);
  return a;
}

test('symptoms after a workout: red flags say stop, others say take care', async () => {
  const a = await ready();
  const s = (await a.call('POST', '/api/workout/start', {})).data;
  const fin = (await a.call('POST', `/api/workout/${s.id}/finish`, { effort: 9, symptoms: ['Knee', 'Chest pain', 'made up'] })).data;
  assert.equal(fin.advice.level, 'stop');
  assert.match(fin.advice.message, /doctor/);
  const state = (await a.call('GET', '/api/state')).data;
  assert.deepEqual(state.workout.done_today.symptoms, ['Knee', 'Chest pain']);
  const { symptomAdvice } = await import('../worker/workouts.js');
  assert.equal(symptomAdvice(['Knee']).level, 'care');
  assert.equal(symptomAdvice([]), null);
});

test('the Shortcut sync is gone', async () => {
  const a = await ready();
  assert.equal((await a.call('POST', '/api/health/ingest', { active_kcal: 500 })).status, 404);
  assert.equal((await a.call('POST', '/api/sync-key', {})).status, 404);
  assert.equal((await a.call('GET', '/api/health')).status, 200);
});

test('reviews: due by cadence, saved with a period', async () => {
  const { reviewStatus } = await import('../worker/coach.js');
  assert.equal(reviewStatus({ review_cadence: 'weekly', onboarded_at: '2026-11-01T00:00:00Z' }, null, '2026-11-08').due, true);
  assert.equal(reviewStatus({ review_cadence: 'monthly', onboarded_at: '2026-11-01T00:00:00Z' }, null, '2026-11-08').days_until, 23);
  assert.equal(reviewStatus({ review_cadence: 'weekly' }, { period_end: '2026-11-05' }, '2026-11-08').due, false);
  const a = await ready();
  assert.equal((await a.call('GET', '/api/state')).data.review.due, false);
});

test('reminders: quiet when there is nothing to say, signed when sent', async () => {
  const { nudgeFor, runNudges, vapidHeader } = await import('../worker/coach.js');
  const base = { workout: { week: { done: 1, goal: 3 }, next: { name: 'Upper A', exercises: [1, 2, 3], minutes: 40 }, active: null, done_today: null }, today_log: null, streak: { days: 4 } };
  assert.match(nudgeFor(base, 0), /Upper A is ready/);
  assert.equal(nudgeFor({ ...base, workout: { ...base.workout, done_today: {} } }, 0), null);
  assert.equal(nudgeFor({ ...base, workout: { ...base.workout, week: { done: 3, goal: 3 } } }, 0), null, 'rest day');
  assert.match(nudgeFor(base, 1), /4-day streak/);
  assert.equal(nudgeFor({ ...base, today_log: { target_met: true } }, 1), null);

  const a = await ready();
  assert.equal((await a.call('POST', '/api/push/subscribe', { endpoint: 'https://evil.test/push' })).status, 400);
  assert.equal((await a.call('POST', '/api/push/subscribe', { endpoint: 'https://web.push.apple.com/abc123' })).status, 200);
  assert.equal((await a.call('PUT', '/api/profile', { nudge_times: ['25:00'] })).status, 400);
  await a.call('PUT', '/api/profile', { nudge_times: ['17:30', '21:00'], timezone: 'UTC' });
  const calls = [];
  const send = async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 201 }); };
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(await runNudges(a.env.DB, new Date(`${day}T17:00:00Z`), send), 0, 'too early');
  assert.equal(await runNudges(a.env.DB, new Date(`${day}T17:31:00Z`), send), 1);
  assert.equal(await runNudges(a.env.DB, new Date(`${day}T17:40:00Z`), send), 0, 'only once per slot');
  assert.equal(calls[0].url, 'https://web.push.apple.com/abc123');
  assert.match(calls[0].init.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{80,}$/);
  const claims = JSON.parse(Buffer.from(calls[0].init.headers.Authorization.match(/t=[^.]+\.([^.]+)\./)[1], 'base64url'));
  assert.equal(claims.sub, 'mailto:manlikewe@gmail.com', 'the operator contact, never the user\'s email');
  assert.match((await a.call('GET', '/api/nudge')).data.body, /is ready/);

  // The signature verifies against the published key.
  const header = await vapidHeader(a.env.DB, 'https://web.push.apple.com/abc123', 'me@example.com');
  const [, jwt, k] = header.match(/t=([^,]+), k=(.+)$/);
  const [h, c, sig] = jwt.split('.');
  const pub = await crypto.subtle.importKey('raw', Buffer.from(k, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, Buffer.from(sig, 'base64url'), Buffer.from(`${h}.${c}`)), true);
  assert.equal(JSON.parse(Buffer.from(c, 'base64url')).aud, 'https://web.push.apple.com');
});

test('photos: a photo saved before Claude was connected is kept, never offered to Claude or deleted', async () => {
  const { sha256 } = await import('../worker/auth.js');
  const photos = await import('../worker/photos.js');
  const a = await ready();
  const db = a.env.DB;
  const uid = (await db.prepare('SELECT id FROM users').first()).id;
  const files = new Map();
  a.env.PHOTOS = { put: async (k, v, o) => files.set(k, { v, o }), get: async (k) => (files.has(k) ? { body: files.get(k).v, httpMetadata: files.get(k).o.httpMetadata, arrayBuffer: async () => files.get(k).v } : null), delete: async (k) => files.delete(k) };

  // Uploaded with no Claude connected.
  const { default: worker } = await import('../worker/index.js');
  const cookie = [...a.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const upload = async (pose) => { const res = await worker.fetch(new Request(`${ORIGIN}/api/photos?kind=body&pose=${pose}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Cookie: cookie }, body: new Uint8Array(10) }), a.env); return { status: res.status, data: await res.json() }; };
  const up = await upload('front');
  assert.equal(up.status, 201);
  assert.equal(up.data.kept, true);

  // Now Claude connects.
  const exp = Math.floor(Date.now() / 1000) + 3600;
  await db.batch([
    db.prepare(`INSERT INTO oauth_tokens (token_hash, kind, client_id, user_id, expires_at) VALUES (?, 'access', 'c', ?, ?)`).bind(await sha256('kept-access'), uid, exp),
    db.prepare(`INSERT INTO oauth_tokens (token_hash, kind, client_id, user_id, expires_at) VALUES (?, 'refresh', 'c', ?, ?)`).bind(await sha256('kept-refresh'), uid, exp),
  ]);
  assert.equal((await a.call('GET', '/api/state')).data.claude.connected, true);
  const tool = async (name, args) => (await a.call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { Authorization: 'Bearer kept-access' })).data.result;

  const listed = await tool('list_photos', { kind: 'body' });
  assert.deepEqual(JSON.parse(listed.content[0].text), [], 'not offered to Claude');
  assert.equal((await tool('view_photo', { id: up.data.id })).isError, true);
  assert.equal((await tool('save_photo_estimate', { id: up.data.id, estimate: { body_fat_low: 20, body_fat_high: 25 } })).isError, true);
  await assert.rejects(() => photos.saveEstimate(db, uid, up.data.id, { estimate: { body_fat_low: 20, body_fat_high: 25 } }, a.env), /not found/);

  // Still there for the user.
  assert.equal(files.size, 1, 'the image is not deleted');
  const mine = (await a.call('GET', '/api/photos?kind=body')).data;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].estimate, null);
  assert.notEqual(mine[0].url, null);

  // A photo taken after connecting is Claude's to review as before.
  const later = await upload('side');
  assert.equal(later.data.kept, false);
  assert.deepEqual(JSON.parse((await tool('list_photos', { kind: 'body' })).content[0].text).map((p) => p.id), [later.data.id]);

  // The user can still delete a kept photo.
  assert.equal((await a.call('DELETE', `/api/photo/${up.data.id}`)).status, 200);
  assert.equal(files.size, 1);
});

test('meal plans, prices and the refresh request', async () => {
  const meals = await import('../worker/meals.js');
  const a = await ready();
  const db = a.env.DB;
  const uid = (await db.prepare('SELECT id FROM users').first()).id;
  await a.call('PUT', '/api/profile', { store: 'Metro', weekly_budget: 150, household: 2, diet: ['no dairy', 'low fat'], conditions: ['high cholesterol'] });
  assert.equal((await a.call('GET', '/api/food')).data.plan, null);
  await a.call('POST', '/api/food/refresh', {});
  assert.equal((await a.call('GET', '/api/food')).data.prices.refresh_requested, true);
  await assert.rejects(() => meals.setPrices(db, uid, { prices: [{ chain: 'Corner Shop', item: 'eggs', price: 4 }] }), /chain/);
  await meals.setPrices(db, uid, { prices: [{ chain: 'Metro', item: 'Eggs', unit: '12 pack', price: 4.49 }] });
  const food = (await a.call('GET', '/api/food')).data;
  assert.equal(food.prices.items, 1);
  assert.equal(food.prices.refresh_requested, false);
  await meals.setMealPlan(db, uid, { days: [{ day: 'Mon', meals: [{ slot: 'dinner', name: 'Chicken and rice', kcal: 650, protein_g: 45, ingredients: ['chicken', 'rice'] }] }], shopping: [{ item: 'Chicken breast', qty: '1 kg', est_price: 13.2 }, { item: 'Rice', est_price: 4 }], reason: 'Inside budget.' });
  const plan = (await a.call('GET', '/api/food')).data.plan;
  assert.equal(plan.est_cost, 17.2);
  assert.equal((await a.call('POST', '/api/food/bought', { index: 0 })).data.shopping[0].bought, true);
});

test('photos: stored privately for Claude, browser estimates validated, owner only', async () => {
  const photos = await import('../worker/photos.js');
  const a = await ready();
  const db = a.env.DB;
  const uid = (await db.prepare('SELECT id FROM users').first()).id;
  const files = new Map();
  const env = { PHOTOS: { put: async (k, v, o) => files.set(k, { v, o }), get: async (k) => (files.has(k) ? { body: files.get(k).v, httpMetadata: files.get(k).o.httpMetadata, arrayBuffer: async () => files.get(k).v } : null), delete: async (k) => files.delete(k) } };
  const req = (q, type = 'image/jpeg', size = 10) => new Request(`https://app.test/api/photos?${q}`, { method: 'POST', headers: { 'Content-Type': type }, body: new Uint8Array(size) });
  await assert.rejects(() => photos.upload(db, env, uid, req('kind=body')), /Pose/);
  await assert.rejects(() => photos.upload(db, env, uid, req('kind=meal', 'text/html')), /JPEG/);
  // Claude is connected, so this photo is offered for review.
  await db.prepare(`INSERT INTO oauth_tokens (token_hash, kind, client_id, user_id, expires_at) VALUES ('r1', 'refresh', 'c', ?, ?)`).bind(uid, Math.floor(Date.now() / 1000) + 3600).run();
  const body = await photos.upload(db, env, uid, req('kind=body&pose=front'));
  assert.equal(body.kept, false);
  assert.equal(body.estimate, null, 'waits for Claude to read it');
  assert.notEqual(body.url, null);
  assert.equal(files.size, 1, 'kept only until it is read');
  assert.equal((await photos.listPhotos(db, uid, 'body')).length, 1);
  await assert.rejects(() => photos.servePhoto(db, env, 'someone-else', body.id), /not found/);
  assert.equal((await photos.servePhoto(db, env, uid, body.id)).headers.get('Cache-Control'), 'private, max-age=86400');
  assert.equal((await photos.photoForClaude(db, env, uid, body.id))[0].type, 'image');
  const read = await photos.saveEstimate(db, uid, body.id, { estimate: { body_fat_low: 20, body_fat_high: 25 } }, env);
  assert.equal(read.estimated_by, 'claude');
  assert.equal(read.url, null);
  assert.equal(files.size, 0, 'deleted once analysed');
  await assert.rejects(() => photos.photoForClaude(db, env, uid, body.id), /already been analysed/);
  await photos.deletePhoto(db, env, uid, body.id);

  // Estimates made in the browser: validated, stored without a photo.
  const ok = await a.call('POST', '/api/photos/estimate', { kind: 'meal', estimate: { name: 'Oats', kcal: 350, protein_g: 12, confidence: 'medium' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.url, null);
  assert.equal(ok.data.estimated_by, 'app');
  assert.equal(ok.data.estimate.kcal, 350);
  assert.equal((await a.call('POST', '/api/photos/estimate', { kind: 'meal', estimate: { unclear: true, notes: 'Not food' } })).status, 201);
  assert.equal((await a.call('POST', '/api/photos/estimate', { kind: 'body', pose: 'front', estimate: { body_fat_low: 18, body_fat_high: 24, notes: 'ok' } })).status, 201);
  for (const bad of [
    { kind: 'meal', estimate: { kcal: 'lots' } },
    { kind: 'meal', estimate: { name: 'Oats', kcal: 9000, protein_g: 1 } },
    { kind: 'body', pose: 'front', estimate: { body_fat_low: 30, body_fat_high: 20 } },
    { kind: 'body', pose: 'front', estimate: { body_fat_low: 1, body_fat_high: 20 } },
    { kind: 'body', pose: 'sideways', estimate: { body_fat_low: 18, body_fat_high: 24 } },
    { kind: 'meal', estimate: { name: 'Oats', kcal: 350, protein_g: 12, items: ['x'.repeat(2100)] } },
    { kind: 'meal', estimate: { name: 'Oats', kcal: 350, protein_g: 12, confidence: 'certain' } },
    { kind: 'snack', estimate: { unclear: true } },
  ]) assert.equal((await a.call('POST', '/api/photos/estimate', bad)).status, 400, JSON.stringify(bad).slice(0, 80));
  assert.equal((await photos.listPhotos(db, 'someone-else')).length, 0, 'another user sees none of it');
  assert.equal((await photos.listPhotos(db, uid)).length, 3);
  assert.equal((await a.call('GET', '/api/state')).data.photo_ai, undefined);
});

test('body shape numbers: defaults, projection toward the goal, overrides', async () => {
  const { defaultMeasurements, projectGoal } = await import('../worker/body.js');
  const d = defaultMeasurements('male', 180, 90);
  assert.ok(d.waist > 85 && d.waist < 110, String(d.waist));
  const g = projectGoal(d, { weight_kg: 90, target_weight_kg: 80, areas: ['shoulders'], overrides: { calf: 40 } });
  assert.ok(g.waist < d.waist - 5);
  assert.ok(g.shoulders > d.shoulders - 2, 'shoulders hold up when they are a target area');
  assert.equal(g.calf, 40);
  const a = await ready();
  const model = (await a.call('GET', '/api/body')).data;
  assert.equal(model.goal, null);
  assert.deepEqual(model.measured, []);
  const future = new Date(Date.now() + 150 * 86400000).toISOString().slice(0, 10);
  await a.call('PUT', '/api/goal', { target_weight_kg: 82, target_date: future, target_areas: ['abs'] });
  const withGoal = (await a.call('PUT', '/api/body', { overrides: { waist: 84, nonsense: 5 } })).data;
  assert.equal(withGoal.goal.waist, 84);
  assert.deepEqual(withGoal.overrides, { waist: 84 });
});

test('projected weight follows the target in force; body fat blends tape and photos', async () => {
  const { project, blendBodyFat } = await import('../worker/calc.js');
  const p = project({ weight_kg: 90, maintenance: 2600, calories: 2050, goal: { target_date: '2027-01-24' }, target_weight_kg: 85, today: '2026-11-15' });
  assert.equal(p.weekly_change_kg, -0.5);
  assert.equal(p.weight_at_goal_date_kg, 85);
  assert.equal(p.reach_date, '2027-01-24');
  assert.equal(project({ weight_kg: 90, maintenance: 2600, calories: 2700, target_weight_kg: 85, today: '2026-11-15' }).reach_date, undefined, 'eating above maintenance never reaches a lower weight');
  assert.deepEqual(blendBodyFat(28, [{ low: 20, high: 24 }, { low: 22, high: 26 }]), { pct: 25.5, tape: 28, photo: 23, photos_used: 2 });
  assert.equal(blendBodyFat(28, []).pct, 28);
  assert.equal(blendBodyFat(null, [{ low: 20, high: 24 }]).pct, 22);
  assert.equal(blendBodyFat(null, []), null);

  const a = await ready();
  const db = a.env.DB, uid = (await db.prepare('SELECT id FROM users').first()).id;
  await a.call('POST', '/api/measurements', { values: { neck: 39, waist: 98 } });
  const tapeOnly = (await a.call('GET', '/api/state')).data.latest.body_fat;
  assert.equal(tapeOnly.photo, null);
  await db.prepare(`INSERT INTO photos (id, user_id, kind, pose, date, object_key, estimate, estimated_by, created_at) VALUES ('p1', ?, 'body', 'front', ?, 'k', ?, 'app', 'now')`).bind(uid, new Date().toISOString().slice(0, 10), JSON.stringify({ body_fat_low: 16, body_fat_high: 20 })).run();
  const state = (await a.call('GET', '/api/state')).data;
  assert.equal(state.latest.body_fat.photo, 18);
  assert.equal(state.latest.body_fat.pct, Math.round(((tapeOnly.tape + 18) / 2) * 10) / 10);
  const future = new Date(Date.now() + 100 * 86400000).toISOString().slice(0, 10);
  await a.call('PUT', '/api/goal', { target_weight_kg: 84, target_date: future });
  await a.call('POST', '/api/target', { calories: 2000, reason: 'x' });
  const proj = (await a.call('GET', '/api/state')).data.projection;
  assert.equal(proj.calories, 2000);
  assert.ok(proj.weight_at_goal_date_kg < 90);
  assert.ok((await a.call('GET', '/api/body')).data.target_body_fat > 0);
});

test('the body figure is the drawing nearest the body fat, with build only once lean', async () => {
  const { pickFigure, VIEWS } = await import('../public/figures.js');
  const { existsSync } = await import('node:fs');
  assert.equal(pickFigure('male', 36, 'lean'), 'A');
  assert.equal(pickFigure('male', 28), 'B');
  assert.equal(pickFigure('male', 22, 'bodybuilder'), 'C');
  assert.equal(pickFigure('male', 16, 'lean'), 'D1');
  assert.equal(pickFigure('male', 10, 'bodybuilder'), 'E3');
  assert.equal(pickFigure('female', 36), 'B');
  assert.equal(pickFigure('female', 24, 'bodybuilder'), 'D3');
  assert.equal(pickFigure('female', 18, 'muscular'), 'E2');
  assert.equal(pickFigure('female', null), 'C');
  for (const sex of ['male', 'female']) for (const key of ['A', 'B', 'C', 'D1', 'D2', 'D3', 'E1', 'E2', 'E3']) for (const v of VIEWS) {
    assert.ok(existsSync(new URL(`../public/figures/${sex}/${key}-${v}.webp`, import.meta.url)), `${sex} ${key} ${v}`);
  }
});

test('a warning sign stays on Today until it is acknowledged, and the stamp card marks the days', async () => {
  const a = app();
  await a.call('POST', '/api/signup', { email: 'me@example.com', password: 'correct horse battery' });
  const home = (await a.call('POST', '/api/onboarding', ANSWERS)).data;
  assert.equal(home.stop, null);
  assert.equal(home.card.days[home.today], 'c', 'the onboarding weigh-in stamps today as a check-in');
  assert.equal(new Date(home.card.start + 'T00:00:00Z').getUTCDay(), 1, 'the card starts on a Monday');

  const s = (await a.call('POST', '/api/workout/start', {})).data;
  await a.call('POST', `/api/workout/${s.id}/finish`, { effort: 6, symptoms: ['Knee'] });
  let state = (await a.call('GET', '/api/state')).data;
  assert.equal(state.stop, null, 'an ordinary symptom is advice, not a stop');
  assert.equal(state.card.days[state.today], 'w', 'a workout day gets the solid stamp');

  const s2 = (await a.call('POST', '/api/workout/start', { day_index: 1 })).data;
  await a.call('POST', `/api/workout/${s2.id}/finish`, { symptoms: ['Chest pain'] });
  state = (await a.call('GET', '/api/state')).data;
  assert.deepEqual(state.stop.symptoms, ['Chest pain']);
  assert.match(state.stop.message, /checked by a doctor/);

  await a.call('PUT', '/api/profile', { stop_cleared: true });
  assert.equal((await a.call('GET', '/api/state')).data.stop, null, 'acknowledging clears it');
});

test('password reset by email', async () => {
  const a = app();
  a.env.MAILER = { sent: [], async send(m) { this.sent.push(m); } };
  const signup = await a.call('POST', '/api/signup', { email: 'me@example.com', password: 'correct horse battery' });
  const oldCookie = signup.headers.get('Set-Cookie').split(';')[0];
  a.signOut();

  const unknown = await a.call('POST', '/api/password/forgot', { email: 'nobody@example.com' });
  const known = await a.call('POST', '/api/password/forgot', { email: 'me@example.com' });
  assert.equal(unknown.status, 200);
  assert.equal(known.status, 200);
  assert.deepEqual(unknown.data, known.data);
  assert.equal(a.env.MAILER.sent.length, 1);
  assert.equal(a.env.MAILER.sent[0].to, 'me@example.com');
  const token = a.env.MAILER.sent[0].text.match(/\/\?reset=([\w-]+)/)[1];
  await a.call('POST', '/api/password/forgot', { email: 'me@example.com' });
  const otherToken = a.env.MAILER.sent[1].text.match(/\/\?reset=([\w-]+)/)[1];
  assert.ok(a.env.MAILER.sent[0].text.includes(`${ORIGIN}/?reset=${token}`));

  assert.equal((await a.call('POST', '/api/password/reset', { token, password: 'short' })).status, 400);
  const uid = (await a.env.DB.prepare(`SELECT id FROM users WHERE email = 'me@example.com'`).first()).id;
  await a.env.DB.batch([
    a.env.DB.prepare(`INSERT INTO oauth_tokens (token_hash, kind, client_id, user_id, expires_at) VALUES ('t1', 'refresh', 'c', ?, ?)`).bind(uid, Date.now()),
    a.env.DB.prepare(`INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, challenge, expires_at) VALUES ('c1', 'c', ?, 'https://claude.ai', 'x', ?)`).bind(uid, Date.now()),
    a.env.DB.prepare(`INSERT INTO oauth_tokens (token_hash, kind, client_id, user_id, expires_at) VALUES ('t2', 'refresh', 'c', 'someone-else', ?)`).bind(Date.now()),
  ]);
  const reset = await a.call('POST', '/api/password/reset', { token, password: 'a brand new password' });
  assert.equal(reset.status, 200);
  assert.equal((await a.env.DB.prepare(`SELECT COUNT(*) AS n FROM oauth_tokens WHERE user_id = ?`).bind(uid).first()).n, 0, 'Claude connector access ends');
  assert.equal((await a.env.DB.prepare(`SELECT COUNT(*) AS n FROM oauth_codes WHERE user_id = ?`).bind(uid).first()).n, 0);
  assert.equal((await a.env.DB.prepare(`SELECT COUNT(*) AS n FROM oauth_tokens WHERE user_id = 'someone-else'`).first()).n, 1, 'other users keep theirs');
  assert.equal(reset.data.user.email, 'me@example.com');
  assert.equal((await a.call('GET', '/api/state')).data.signed_in, true, 'the fresh cookie works straight away');
  a.signOut();
  assert.equal((await a.call('GET', '/api/state', undefined, { Cookie: oldCookie })).data.signed_in, false);
  assert.equal((await a.call('POST', '/api/login', { email: 'me@example.com', password: 'correct horse battery' })).status, 401);
  assert.equal((await a.call('POST', '/api/login', { email: 'me@example.com', password: 'a brand new password' })).status, 200);
  assert.equal((await a.call('GET', '/api/state')).data.signed_in, true);

  assert.equal((await a.call('POST', '/api/password/reset', { token, password: 'yet another password' })).status, 400);
  assert.equal((await a.call('POST', '/api/password/reset', { token: otherToken, password: 'yet another password' })).status, 400, 'other unused links die too');

  // A cookie from before session_gen existed (no gen) still works while the user's session_gen is 0.
  const legacy = app();
  await legacy.call('POST', '/api/signup', { email: 'old@example.com', password: 'correct horse battery' });
  const payload = Buffer.from(JSON.stringify({ uid: (await legacy.env.DB.prepare(`SELECT id FROM users`).first()).id, exp: Date.now() + 100000 })).toString('base64url');
  const key = await legacy.env.DB.prepare(`SELECT value FROM meta WHERE key = 'session_key'`).first();
  const sig = createHmac('sha256', key.value).update(payload).digest('base64url');
  legacy.signOut();
  assert.equal((await legacy.call('GET', '/api/state', undefined, { Cookie: `afo_session=${payload}.${sig}` })).data.signed_in, true);

  await a.call('POST', '/api/password/forgot', { email: 'me@example.com' });
  const second = a.env.MAILER.sent.at(-1).text.match(/\/\?reset=([\w-]+)/)[1];
  const hash = createHash('sha256').update(second).digest('base64url');
  await a.env.DB.prepare(`UPDATE password_resets SET expires_at = ? WHERE token_hash = ?`).bind(Date.now() - 1000, hash).run();
  const expired = await a.call('POST', '/api/password/reset', { token: second, password: 'yet another password' });
  assert.equal(expired.status, 400);
  assert.equal(expired.data.error, 'This reset link has expired or was already used. Ask for a new one.');

  for (let i = 0; i < 4; i++) await a.call('POST', '/api/password/forgot', { email: 'me@example.com' });
  assert.equal(a.env.MAILER.sent.length, 3, 'no more than three emails in an hour');

  // A failing mailer must not change the response.
  const b = app();
  b.env.MAILER = { async send() { throw new Error('mail down'); } };
  await b.call('POST', '/api/signup', { email: 'me@example.com', password: 'correct horse battery' });
  b.signOut();
  const realConsoleError = console.error;
  console.error = () => {};
  try {
    const failing = await b.call('POST', '/api/password/forgot', { email: 'me@example.com' });
    const none = await b.call('POST', '/api/password/forgot', { email: 'nobody@example.com' });
    assert.equal(failing.status, 200);
    assert.deepEqual(failing.data, none.data);
  } finally { console.error = realConsoleError; }
});

test('every table that holds user data is covered by deletion', async () => {
  const { USER_TABLES } = await import('../worker/account.js');
  const a = app();
  await a.call('GET', '/api/state'); // runs the migrations
  const tables = (await a.env.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all()).results.map((r) => r.name);
  const holding = [];
  for (const name of tables) {
    const cols = (await a.env.DB.prepare(`PRAGMA table_info(${name})`).all()).results.map((c) => c.name);
    if (cols.includes('user_id')) holding.push(name);
  }
  assert.deepEqual([...USER_TABLES].sort(), holding.sort());
});

test('deleting an account removes everything of theirs and nothing of anyone else\'s', async () => {
  const { USER_TABLES } = await import('../worker/account.js');
  const { generateKeyPairSync } = await import('node:crypto');
  const revoked = [];
  const a = app({
    APPLE_SERVICES_ID: 'com.example.web', APPLE_TEAM_ID: 'TEAM123456', APPLE_KEY_ID: 'KEY1234567',
    APPLE_PRIVATE_KEY: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
    APPLE_FETCH: async (url, init) => { revoked.push(String(url)); return new Response('', { status: 500 }); },
  });
  const db = a.env.DB;
  // A fake R2 whose list() pages two keys at a time, with stable cursors like the real one.
  const files = new Map();
  a.env.PHOTOS = {
    put: async (k, v) => files.set(k, v),
    delete: async (k) => files.delete(k),
    list: async ({ prefix, cursor }) => {
      const keys = [...files.keys()].filter((k) => k.startsWith(prefix) && (!cursor || k > cursor)).sort();
      const page = keys.slice(0, 2);
      const truncated = keys.length > 2;
      const last = page[page.length - 1];
      return { objects: page.map((key) => ({ key })), truncated, cursor: truncated ? last : undefined };
    },
  };
  await a.call('POST', '/api/signup', { email: 'a@example.com', password: 'correct horse battery' });
  const oldCookie = [...a.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const uidA = (await db.prepare(`SELECT id FROM users WHERE email = 'a@example.com'`).first()).id;
  await a.call('POST', '/api/onboarding', ANSWERS);
  assert.equal((await a.call('POST', '/api/weight', { kg: 80 })).status, 200);
  assert.equal((await a.call('POST', '/api/day', { calories: 2000, protein_g: 120 })).status, 200);
  const photos = await import('../worker/photos.js');
  for (let i = 0; i < 3; i++) await photos.upload(db, a.env, uidA, new Request('https://app.test/api/photos?kind=body&pose=front', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: new Uint8Array(10) }));
  const wid = 'w-a';
  await db.prepare(`INSERT INTO workouts (id, user_id, date, status, started_at, finished_at) VALUES (?, ?, '2026-01-01', 'done', 'x', 'y')`).bind(wid, uidA).run();
  await db.prepare(`INSERT INTO workout_items (workout_id, position, exercise_id) VALUES (?, 0, 'squat')`).bind(wid).run();
  await db.prepare(`INSERT INTO user_prices (user_id, chain, item, unit, price, as_of) VALUES (?, 'Metro', 'eggs', 'dozen', 4, '2026-01-01')`).bind(uidA).run();
  await db.prepare(`INSERT INTO apple_accounts (sub, user_id, refresh_token, created_at) VALUES ('sub-a', ?, 'rt-a', 'x')`).bind(uidA).run();
  const { reg, verifier, params } = await connect(a);
  const ok = await a.call('POST', '/oauth/authorize', new URLSearchParams({ ...params, decision: 'allow' }));
  const code = new URL(ok.headers.get('Location')).searchParams.get('code');
  const tokens = await a.call('POST', '/oauth/token', new URLSearchParams({ grant_type: 'authorization_code', code, client_id: params.client_id, redirect_uri: params.redirect_uri, code_verifier: verifier }));
  const bearer = { Authorization: `Bearer ${tokens.data.access_token}` };
  const ping = () => a.call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, bearer);
  assert.equal((await ping()).status, 200);
  assert.ok(files.size >= 3);
  await files.set('someone-else/body/x', 1);

  a.signOut();
  await a.call('POST', '/api/signup', { email: 'b@example.com', password: 'another password' });
  assert.equal((await a.call('POST', '/api/weight', { kg: 70 })).status, 200);
  const uidB = (await db.prepare(`SELECT id FROM users WHERE email = 'b@example.com'`).first()).id;
  a.signOut();

  const asA = (method, path, body) => a.call(method, path, body, { Cookie: oldCookie });
  assert.equal((await asA('POST', '/api/account/delete', { confirm: 'nope' })).status, 400);
  assert.equal((await asA('POST', '/api/account/delete', {})).data.error, 'Type DELETE to confirm.');
  assert.equal((await asA('GET', '/api/state')).data.signed_in, true);

  const errors = console.error; const logged = []; console.error = (...m) => logged.push(m);
  let res;
  try { res = await asA('POST', '/api/account/delete', { confirm: 'DELETE' }); } finally { console.error = errors; }
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { ok: true });
  assert.match(res.headers.get('Set-Cookie'), /Max-Age=0/);
  assert.equal(revoked.length, 1);
  assert.equal(logged.length, 1); // Apple refused the revoke: logged, not fatal

  for (const t of USER_TABLES) assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id = ?`).bind(uidA).first()).n, 0, t);
  assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM workout_items WHERE workout_id = ?`).bind(wid).first()).n, 0);
  assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE id = ?`).bind(uidA).first()).n, 0);
  assert.deepEqual([...files.keys()], ['someone-else/body/x']);
  assert.equal((await a.call('GET', '/api/state', undefined, { Cookie: oldCookie })).data.signed_in, false);
  assert.equal((await ping()).status, 401);
  assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM weights WHERE user_id = ?`).bind(uidB).first()).n, 1);
  assert.equal((await a.call('POST', '/api/signup', { email: 'a@example.com', password: 'correct horse battery' })).status, 201);
});

test('the app page carries a content security policy', async () => {
  const ASSETS = { fetch: async (req) => new URL(req.url).pathname.endsWith('.css') ? new Response('a{}', { headers: { 'Content-Type': 'text/css' } }) : new Response('<html></html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }) };
  const a = app({ ASSETS });
  const page = await a.call('GET', '/');
  const csp = page.headers.get('Content-Security-Policy');
  assert.ok(csp.includes("script-src 'self';"));
  assert.match(csp, /connect-src[^;]*https:\/\/api\.anthropic\.com/);
  assert.equal(page.headers.get('Referrer-Policy'), 'no-referrer');
  const css = await a.call('GET', '/styles.css');
  assert.equal(css.headers.get('Content-Security-Policy'), null);
});

test('the password reset script writes a hash the app accepts, for that account only', async () => {
  const { resetStatement } = await import('../scripts/reset-password.js');
  const a = app();
  await a.call('POST', '/api/signup', { email: 'me@example.com', password: 'correct horse battery' });
  a.signOut();
  await a.call('POST', '/api/signup', { email: 'other@example.com', password: 'another good password' });
  a.signOut();
  await assert.rejects(resetStatement('short', 'me@example.com'), /at least 10/);
  await assert.rejects(resetStatement('a brand new passphrase'), /Say which account/);
  await a.env.DB.prepare(await resetStatement('a brand new passphrase', 'Me@Example.com')).run();
  assert.equal((await a.call('POST', '/api/login', { email: 'me@example.com', password: 'correct horse battery' })).status, 401, 'the old password stops working');
  assert.equal((await a.call('POST', '/api/login', { email: 'me@example.com', password: 'a brand new passphrase' })).status, 200, 'the new one signs in');
  a.signOut();
  assert.equal((await a.call('POST', '/api/login', { email: 'other@example.com', password: 'another good password' })).status, 200, 'other accounts are untouched');
});
