// Apple Health data posted by the iPhone app: daily numbers, weigh-ins and workouts recorded elsewhere.
import { HttpError } from './auth.js';
import { addDays } from './calc.js';
import { getProfile, weightStatement, todayIn } from './store.js';

const REFUSED = 'That Health data could not be saved. Update the app and try again.';
const LIMITS = { days: 400, weights: 400, workouts: 1000, deleted_workouts: 1000 };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ACTIVITY = /^[a-z_]{1,40}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const refuse = () => { throw new HttpError(400, REFUSED); };

function list(payload, name) {
  const value = payload[name];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > LIMITS[name]) refuse();
  return value;
}

function date(value) {
  if (typeof value !== 'string' || !DATE.test(value) || Number.isNaN(Date.parse(value + 'T00:00:00Z'))) refuse();
  return value;
}

// A missing number stays missing; anything present must be a whole, sensible count.
function count(value, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) refuse();
  return Math.round(value);
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function instant(value) {
  const ms = typeof value === 'string' && ISO.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(ms)) refuse();
  return ms;
}

function validate(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) refuse();
  const rows = (name) => list(payload, name).map((r) => { if (!r || typeof r !== 'object' || Array.isArray(r)) refuse(); return r; });
  const days = rows('days').map((d) => ({
    date: date(d.date), steps: count(d.steps, 1e6), active_kcal: count(d.active_kcal, 1e5), exercise_minutes: count(d.exercise_minutes, 1440),
  }));
  const weights = rows('weights').map((w) => {
    if (typeof w.kg !== 'number' || !(w.kg >= 25 && w.kg <= 400)) refuse();
    return { date: date(w.date), kg: w.kg };
  });
  const workouts = rows('workouts').map((w) => {
    if (typeof w.uuid !== 'string' || !w.uuid || w.uuid.length > 100) refuse();
    if (typeof w.activity !== 'string' || !ACTIVITY.test(w.activity)) refuse();
    const start = instant(w.start);
    const end = instant(w.end);
    if (end <= start || end - start > DAY_MS) refuse();
    return { uuid: w.uuid, activity: w.activity, start: new Date(start).toISOString(), startMs: start, end: new Date(end).toISOString(), minutes: Math.round((end - start) / 60000), kcal: count(w.kcal, 1e5) };
  });
  const deleted = list(payload, 'deleted_workouts').map((u) => { if (typeof u !== 'string' || !u || u.length > 100) refuse(); return u; });
  // The first day the app read weights for. Optional; when given, Health weights from then on that are not in this sync were deleted in Health.
  let weightsFrom = null;
  if (payload.weights_from !== undefined && payload.weights_from !== null) {
    weightsFrom = date(payload.weights_from);
    // Clamped, not refused: a phone that last synced over a year ago would otherwise be stuck for good.
    const earliest = addDays(new Date().toISOString().slice(0, 10), -LIMITS.weights);
    if (weightsFrom < earliest) weightsFrom = earliest;
  }
  return { days, weights, workouts, deleted, weightsFrom };
}

export async function sync(db, uid, payload) {
  // Everything is checked before anything is written, so a refused sync saves nothing.
  const { days, weights, workouts, deleted, weightsFrom } = validate(payload);
  const profile = await getProfile(db, uid);
  const statements = [];
  for (const d of days) {
    statements.push(db.prepare(`INSERT INTO health_days (user_id, date, steps, active_kcal, exercise_minutes) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, date) DO UPDATE SET steps = COALESCE(excluded.steps, steps), active_kcal = COALESCE(excluded.active_kcal, active_kcal), exercise_minutes = COALESCE(excluded.exercise_minutes, exercise_minutes)`)
      .bind(uid, d.date, d.steps, d.active_kcal, d.exercise_minutes));
  }
  for (const w of workouts) {
    statements.push(db.prepare(`INSERT INTO health_workouts (user_id, uuid, activity, start, end, minutes, kcal, date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id, uuid) DO UPDATE SET activity = excluded.activity, start = excluded.start, end = excluded.end, minutes = excluded.minutes, kcal = excluded.kcal, date = excluded.date`)
      .bind(uid, w.uuid, w.activity, w.start, w.end, w.minutes, w.kcal, todayIn(profile.timezone, new Date(w.startMs))));
  }
  if (weightsFrom) {
    // Only Health's own weights, and only days this sync covers. json_each keeps it to one bound list, under D1's parameter limit.
    statements.push(db.prepare(`DELETE FROM weights WHERE user_id = ? AND source = 'health' AND date >= ? AND date <= ? AND date NOT IN (SELECT value FROM json_each(?))`)
      .bind(uid, weightsFrom, todayIn(profile.timezone), JSON.stringify(weights.map((w) => w.date))));
  }
  for (const w of weights) statements.push(weightStatement(db, uid, w.date, Math.round(w.kg * 100) / 100, 'health'));
  for (const u of deleted) statements.push(db.prepare(`DELETE FROM health_workouts WHERE user_id = ? AND uuid = ?`).bind(uid, u));
  statements.push(db.prepare(`UPDATE profiles SET health_synced_at = ? WHERE user_id = ?`).bind(new Date().toISOString(), uid));
  await db.batch(statements);
  // A separate round trip: a failure between the two self-heals on the next sync, finish or discard.
  await rematch(db, uid);
  return { ok: true, health: await healthView(db, uid) };
}

const VIEW_DAYS = 14; // the Health card's history
const STALE_DAYS = 7; // a card older than this would be frozen, so it is hidden

// When the phone last synced, or null. Settings shows it even after the card is hidden as stale.
export async function healthSyncedAt(db, uid) {
  return (await db.prepare(`SELECT health_synced_at FROM profiles WHERE user_id = ?`).bind(uid).first())?.health_synced_at ?? null;
}

// What the app shows: the last 14 days that have a row (newest first), or null with no recent sync.
export async function healthView(db, uid) {
  const row = await db.prepare(`SELECT health_synced_at FROM profiles WHERE user_id = ?`).bind(uid).first();
  const synced = row?.health_synced_at;
  if (!synced || Date.now() - Date.parse(synced) > STALE_DAYS * DAY_MS) return null;
  const today = todayIn((await getProfile(db, uid)).timezone);
  const rows = await db.prepare(`SELECT date, steps, active_kcal, exercise_minutes FROM health_days WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date DESC`)
    .bind(uid, addDays(today, 1 - VIEW_DAYS), today).all();
  const days = rows.results.map((r) => ({ date: r.date, steps: r.steps ?? null, active_kcal: r.active_kcal ?? null, exercise_minutes: r.exercise_minutes ?? null }));
  const { date: _date, ...numbers } = days.find((d) => d.date === today) ?? {};
  return { synced_at: synced, today: days[0]?.date === today ? numbers : null, days };
}

const REMATCH_DAYS = 9; // the matching window
const SESSION_CAP_MS = 4 * 60 * 60 * 1000; // an in-app workout never spans more than this for matching

// Pairs each outside workout with the in-app workout it overlaps most (earlier start wins a tie), so one
// session recorded twice counts once. An in-app workout spans from its start to its finish (or now while it
// runs), capped at 4 hours so one left open for days does not swallow later workouts.
// Looks at the last 9 days (REMATCH_DAYS). Anything that started before then is settled: an outside workout
// keeps its match and an in-app workout keeps its calories, because the other side of the pair may not be loaded.
export async function rematch(db, uid) {
  const now = Date.now();
  const cutoffMs = now - REMATCH_DAYS * DAY_MS;
  const cutoff = new Date(cutoffMs).toISOString();
  const [outside, inApp] = await Promise.all([
    // By end, so a recording that began before the window but overlaps a session inside it still adds its calories.
    db.prepare(`SELECT uuid, start, end, kcal, matched_workout_id FROM health_workouts WHERE user_id = ? AND end >= ?`).bind(uid, cutoff).all(),
    db.prepare(`SELECT id, started_at, finished_at, kcal FROM workouts WHERE user_id = ? AND (status = 'active' OR (status = 'done' AND finished_at >= ?))`).bind(uid, cutoff).all(),
  ]);
  const sessions = inApp.results.map((w) => {
    const from = Date.parse(w.started_at);
    return { ...w, from, to: Math.min(w.finished_at ? Date.parse(w.finished_at) : now, from + SESSION_CAP_MS), sum: null };
  }).sort((a, b) => a.from - b.from);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const statements = [];
  for (const o of outside.results) {
    const from = Date.parse(o.start);
    const to = Date.parse(o.end);
    let best = null;
    if (from < cutoffMs) {
      best = byId.get(o.matched_workout_id) ?? null;
    } else {
      let bestOverlap = 0;
      for (const s of sessions) {
        const overlap = Math.min(to, s.to) - Math.max(from, s.from);
        if (overlap > bestOverlap) { best = s; bestOverlap = overlap; }
      }
      const id = best ? best.id : null;
      if ((o.matched_workout_id ?? null) !== id) statements.push(db.prepare(`UPDATE health_workouts SET matched_workout_id = ? WHERE user_id = ? AND uuid = ?`).bind(id, uid, o.uuid));
    }
    if (best && o.kcal !== null) best.sum = (best.sum ?? 0) + o.kcal;
  }
  for (const s of sessions) {
    if (s.from < cutoffMs) continue;
    if ((s.kcal ?? null) !== s.sum) statements.push(db.prepare(`UPDATE workouts SET kcal = ? WHERE user_id = ? AND id = ?`).bind(s.sum, uid, s.id));
  }
  if (statements.length) await db.batch(statements);
}
