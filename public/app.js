import { drawSketch } from '/sketch.js';
import { keyStore, keyProblem, estimatePhoto } from '/estimate.js';
import { native, newNonce, sha256b64url } from '/native.js';
import { pickFigure, figureLabel, figureStrip, mountFigure } from '/figures.js';
// All For One web app. No build step and no dependencies: this file is served as written.
// The server stores metric values; this file converts for display when the profile says imperial.
//
// Design rules this file follows:
//   - Today is an attendance card: showing up stamps the day. One job is the anchor; logging is one sheet.
//   - Logging is confirm-not-type: values come pre-filled and one tap completes an exercise.
//   - Saves are optimistic and roll back if they fail. Settings save as you change them.
//   - A warning sign stays on Today until the owner acknowledges it.
//   - Everything is available from day one.

const $app = document.getElementById('app');
const $toast = document.getElementById('toast');
const $sheet = document.getElementById('sheet');
const $busy = document.getElementById('busy');
const state = {
  data: null, tab: 'today', view: 'tabs', sub: null, subFrom: null, history: null, targets: null, plan: null, authError: '', authMode: 'login', forgotSent: false, resetToken: null,
  session: null, setPos: null, editWeight: null, result: null, finish: { effort: null, feeling: null, symptoms: [], hurt: false },
  body: null, bodyView: 'now', bodyShown: null, photos: null, food: null, mealResult: null, confirmRefresh: false,
  intro: { step: 0, units: 'metric', equipment: [] }, sheet: null, stamped: null, figView: 'front', reviewOpen: false, saved: null,
  workouts: null, healthStatus: null, healthConnecting: false,
};

const SITES = ['neck', 'shoulders', 'chest', 'waist', 'belly', 'hips', 'bicep', 'forearm', 'thigh', 'calf'];
const AREAS = ['abs', 'waist', 'chest', 'shoulders', 'back', 'arms', 'glutes', 'legs', 'calf'];
const ACTIVITY = {
  sedentary: 'Mostly sitting, little exercise', light: '1 to 3 workouts a week', moderate: '3 to 5 workouts a week',
  active: '6 to 7 workouts a week', very_active: 'Physical job plus training',
};
const GOALS = { fat_loss: ['Lose fat', 'Lean out while keeping muscle'], strength: ['Get stronger', 'Heavier lifts, fewer reps'], consistency: ['Be consistent', 'Build the habit first'], general_health: ['General health', 'Feel better, move more'] };
const LEVELS = { beginner: ['New to this', 'Little or no training lately'], intermediate: ['Some experience', 'I know the basic movements'], advanced: ['Experienced', 'I train regularly'] };
const KIT = { dumbbell: 'Dumbbells', barbell: 'Barbell', kettlebells: 'Kettlebells', bands: 'Bands', cable: 'Cables', machine: 'Machines', other: 'Pull-up or dip bars', 'e-z curl bar': 'EZ bar', 'exercise ball': 'Exercise ball', 'medicine ball': 'Medicine ball', 'foam roll': 'Foam roller' };
const FEELINGS = ['Strong', 'Good', 'Tired', 'Sore', 'Drained'];
const SYMPTOMS = ['Knee', 'Lower back', 'Shoulder', 'Wrist', 'Dizzy', 'Chest pain', 'Short of breath'];
const RED_FLAGS = ['Dizzy', 'Chest pain', 'Short of breath']; // the same list the server uses for stop advice
const EFFORT = ['', 'Very easy: a warm-up', 'Easy: could chat the whole time', 'Light: breathing a little harder', 'Comfortable: steady and in control', 'Moderate: working, still smooth', 'Steady push: the last reps take focus', 'Hard: two or three reps left in you', 'Very hard: one rep left at most', 'Near max: nothing to spare', 'All out: everything you had'];
const CADENCE = { weekly: 'Every week', biweekly: 'Every 2 weeks', monthly: 'Every month' };
const UNITS = { metric: 'kg and cm', imperial: 'lb and inches' };
const SEXES = { male: 'Male', female: 'Female' };
const BUILDS = { lean: 'Lean', muscular: 'Muscular', bodybuilder: 'Bodybuilder' };
// Outside workouts from Apple Health: the slug the iPhone app sends, the stamp's word and the row's name.
const ACTIVITY_STAMP = { walking: 'WALK', running: 'RUN', cycling: 'RIDE', swimming: 'SWIM', hiking: 'HIKE', strength: 'LIFT', hiit: 'HIIT', yoga: 'YOGA', dance: 'DANCE', rowing: 'ROW', elliptical: 'CARDIO', other: 'WORKOUT' };
const ACTIVITY_NAME = { walking: 'Walk', running: 'Run', cycling: 'Ride', swimming: 'Swim', hiking: 'Hike', strength: 'Strength training', hiit: 'HIIT', yoga: 'Yoga', dance: 'Dance', rowing: 'Rowing', elliptical: 'Elliptical', other: 'Workout' };
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const LB = 2.20462;
const IN = 2.54;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const imperial = () => (state.data?.profile?.onboarded_at ? state.data.profile.units : state.intro.units) === 'imperial';
const r1 = (n) => Math.round(n * 10) / 10;
const wUnit = () => (imperial() ? 'lb' : 'kg');
const lUnit = () => (imperial() ? 'in' : 'cm');
const wOut = (kg) => (kg == null ? '' : r1(imperial() ? kg * LB : kg));
const wIn = (v) => (v === '' || v == null ? null : imperial() ? Number(v) / LB : Number(v));
const lOut = (cm) => (cm == null ? '' : r1(imperial() ? cm / IN : cm));
const lIn = (v) => (v === '' || v == null ? null : imperial() ? Number(v) * IN : Number(v));
const niceDate = (d) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const longDate = (d) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
// "DEC 19": the date a stamp carries.
const stampDay = (d) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
// A Health number, or a dash when the phone had none.
const healthNum = (n) => (n == null ? '—' : Number(n).toLocaleString());
// How long ago, plainly: just now, 5 min ago, 3 h ago, yesterday.
function ago(iso) {
  const min = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  if (!(min >= 1)) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h ago`;
  if (min < 48 * 60) return 'yesterday';
  return `${Math.floor(min / (24 * 60))} days ago`;
}
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ } } };

/* ---------- drawn marks ---------- */

const ICON = {
  today: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="5.5"/><path d="M9.6 12.2l1.7 1.7 3.2-3.4"/>',
  train: '<path d="M6.5 7v10M3.5 9.5v5M17.5 7v10M20.5 9.5v5M6.5 12h11"/>',
  body: '<circle cx="12" cy="5" r="2.3"/><path d="M6 9.5l6 1 6-1M12 10.5v4.5M12 15l-3 6M12 15l3 6"/>',
  food: '<path d="M3.5 11.5h17a8.5 8.5 0 0 1-17 0zM8 8c0-1.5 1.5-1.5 1.5-3M12.5 8c0-1.5 1.5-1.5 1.5-3"/>',
  you: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><circle cx="9" cy="11" r="2"/><path d="M6 15.5c.6-1.4 1.7-2 3-2s2.4.6 3 2M14.5 10h3.5M14.5 13h3.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>', back: '<path d="M14.5 5.5L8 12l6.5 6.5"/>', close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', prev: '<path d="M14.5 5.5L8 12l6.5 6.5"/>', next: '<path d="M9.5 5.5L16 12l-6.5 6.5"/>',
};
const icon = (name, label) => `<svg class="i" viewBox="0 0 24 24" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>${ICON[name]}</svg>`;

// A day's stamp leans a little differently every time, like a real one.
const lean = (key) => { let h = 0; for (const c of String(key)) h = (h * 31 + c.charCodeAt(0)) | 0; return (Math.abs(h) % 25) - 12; };
const CHECKMARK = '<path d="M34 51l11 11 22-24" fill="none" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>';
function stamp(kind, key, landing) {
  const ring = '<circle cx="50" cy="50" r="44" fill="none" stroke="currentColor" stroke-width="6"/><circle cx="50" cy="50" r="35" fill="none" stroke="currentColor" stroke-width="2.5"/>';
  const solid = '<circle cx="50" cy="50" r="47" fill="currentColor"/><circle cx="50" cy="50" r="38" fill="none" style="stroke:var(--sheet)" stroke-width="2.5"/>';
  const body = kind === 'w' ? `${solid}<g style="stroke:var(--sheet)">${CHECKMARK}</g>` : `${ring}<g stroke="currentColor">${CHECKMARK}</g>`;
  return `<span class="stamp${landing ? ' landing' : ''}" style="--r:${lean(key)}deg" aria-hidden="true"><svg viewBox="0 0 100 100"><g filter="url(#ink)">${body}</g></svg></span>`;
}
// The finish stamp carries its words around the rim.
function bigStamp(date) {
  return `<span class="stamp landing bigstamp" style="--r:-9deg" aria-hidden="true"><svg viewBox="0 0 100 100"><defs><path id="rim" d="M50 50m-37 0a37 37 0 1 1 74 0a37 37 0 1 1-74 0"/></defs><g filter="url(#ink)">
    <circle cx="50" cy="50" r="47" fill="none" stroke="currentColor" stroke-width="3.5"/><circle cx="50" cy="50" r="28" fill="none" stroke="currentColor" stroke-width="2"/>
    <text font-size="8" font-weight="800" fill="currentColor" font-family="system-ui, sans-serif"><textPath href="#rim" textLength="226" lengthAdjust="spacing">WORKOUT DONE · ${esc(niceDate(date).toUpperCase())} · ALL FOR ONE ·</textPath></text>
    <g stroke="currentColor" transform="translate(50 50) scale(.62) translate(-50 -50)">${CHECKMARK}</g></g></svg></span>`;
}

// An outside workout's stamp: the activity across the middle and the day beneath, like a date stamp.
function labelStamp(label, date, key) {
  const size = label.length <= 4 ? 22 : label.length <= 5 ? 19 : 15;
  return `<span class="stamp" style="--r:${lean(key)}deg" aria-hidden="true"><svg viewBox="0 0 100 100"><g filter="url(#ink)">
    <circle cx="50" cy="50" r="45" fill="none" stroke="currentColor" stroke-width="5"/><circle cx="50" cy="50" r="37" fill="none" stroke="currentColor" stroke-width="2"/>
    <text x="50" y="${50 + size * 0.3}" text-anchor="middle" font-size="${size}" font-weight="800" fill="currentColor" style="font-family:var(--num);font-stretch:condensed">${esc(label)}</text>
    <text x="50" y="72" text-anchor="middle" font-size="11" font-weight="800" fill="currentColor" font-family="system-ui, sans-serif">· ${stampDay(date)} ·</text></g></svg></span>`;
}

/* ---------- talking to the server ---------- */

let waiting = 0, busyTimer;
function wait(promise) {
  waiting += 1;
  clearTimeout(busyTimer);
  busyTimer = setTimeout(() => $busy.classList.add('on'), 250);
  return promise.finally(() => { waiting -= 1; if (!waiting) { clearTimeout(busyTimer); $busy.classList.remove('on'); } });
}

async function api(method, path, body) {
  let res;
  try {
    res = await wait(fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }));
  } catch {
    throw Object.assign(new Error('No signal, so that was not saved. Try again.'), { offline: true });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'That did not work. Try again in a moment.');
  return data;
}

// Tells the iPhone app something was logged today, so it can skip the rest of today's reminders. Passes its argument through.
const loggedToday = (out) => { try { native?.post('reminders.loggedToday'); } catch { /* the app is not listening */ } return out; };

let toastTimer;
// A short message near the thumb. With `undo` it carries an Undo button and stays longer.
function toast(message, undo, bad) {
  // An open sheet sits in the browser's top layer; the toast moves inside it so it stays visible.
  const host = $sheet.open ? $sheet : document.body;
  if ($toast.parentElement !== host) host.append($toast);
  $toast.textContent = message;
  if (undo) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Undo' });
    b.onclick = () => { $toast.classList.remove('show', 'has-undo'); Promise.resolve(undo()).then(load).then(() => toast('Undone.')).catch((e) => toast(e.message, null, true)); };
    $toast.append(b);
  }
  $toast.classList.toggle('has-undo', !!undo);
  $toast.classList.toggle('bad', !!bad);
  $toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show', 'has-undo'), undo ? 6000 : bad ? 5000 : 2800);
}
const fail = (e) => toast(e.message, null, true);

// Destructive taps ask twice: the first tap turns the button into a plain statement of what will
// happen, and it resets on its own if the second tap never comes.
function armed(el, prompt) {
  if (el.dataset.armed) return true;
  el.dataset.armed = '1'; el.dataset.label = el.innerHTML; el.textContent = prompt; el.classList.add('armed');
  setTimeout(() => { if (el.isConnected && el.dataset.armed) { delete el.dataset.armed; el.innerHTML = el.dataset.label; el.classList.remove('armed'); } }, 4000);
  return false;
}

// Whether the last load was signed in, so the iPhone app hears once per sign-in that the page can post Health data.
let healthReadySent = false;

async function load() {
  state.data = await api('GET', '/api/state');
  const d = state.data;
  if (d.signed_in && !healthReadySent) { try { native?.post('health.ready'); } catch { /* the app is not listening */ } }
  healthReadySent = !!d.signed_in;
  // The browser key belongs to whoever was signed in: it goes when they do (sign-out, deletion or an expired session).
  // A key belongs to whoever saved it: signed out (even by an expired session) means it goes.
  if (!d.signed_in) keyStore.set(null);
  // The phone's Health connection and reminders belong to the account too. Safe to repeat on every signed-out load.
  if (!d.signed_in && native) {
    try { native.post('health.reset'); } catch { /* the app is not listening */ }
    native.call('reminders.set', { times: [] }).catch(() => {});
  }
  // Reminders off on the account (or set on the web): the phone schedules none. Turning them on is only ever asked for.
  if (d.signed_in && native && !(d.profile.nudge_times || []).length) native.call('reminders.set', { times: [] }).catch(() => {});
  if (d.signed_in) {
    if (!d.profile.onboarded_at) state.view = 'intro';
    else if (state.view === 'intro') state.view = 'tabs';
    const tabs = state.view === 'tabs';
    const jobs = [];
    if (tabs && state.tab === 'body') jobs.push(Promise.all([api('GET', '/api/history?days=90'), api('GET', '/api/body'), d.photo_storage ? api('GET', '/api/photos?kind=body') : []]).then(([h, b, p]) => { state.history = h; state.body = b; state.photos = p; }));
    if (tabs && (state.tab === 'food' || state.sub === 'calories')) jobs.push(api('GET', '/api/food').then((f) => { state.food = f; }));
    if (tabs && (state.tab === 'train' || state.sub === 'calories')) jobs.push(Promise.all([api('GET', '/api/targets'), api('GET', '/api/plan')]).then(([t, p]) => { state.targets = t; state.plan = p.plan; }));
    if (tabs && state.tab === 'train' && !state.sub) jobs.push(api('GET', '/api/workouts?days=30').then((w) => { state.workouts = w; }));
    if (native && tabs && state.tab === 'you' && !state.sub) jobs.push(native.call('health.status').then((s) => { state.healthStatus = s; }, () => {}));
    if (tabs && state.sub === 'goal' && !state.body) jobs.push(api('GET', '/api/body').then((b) => { state.body = b; }));
    await Promise.all(jobs);
    if (state.view === 'workout' || state.view === 'set') state.session = d.workout.active || state.session;
  }
  render();
}

// Run a save, then reload and say what happened. Errors show plainly instead of failing silently.
async function save(work, message) {
  try {
    const out = await work();
    await load();
    if (message) toast(typeof message === 'function' ? message(out) : message);
    return true;
  } catch (e) {
    fail(e);
    return false;
  }
}

/* ---------- shared pieces ---------- */

const demo = (id, thumb, hero) => `<div class="demo${thumb ? ' thumb' : ''}"${hero ? ' style="view-transition-name:hero"' : ''}><img src="/exercises/${id}/0.webp" alt="" loading="lazy" decoding="async"><img src="/exercises/${id}/1.webp" alt="" loading="lazy" decoding="async"></div>`;
const loaded = (x) => x.equipment && !/body ?only|none|bodyweight/i.test(x.equipment);
const dose = (x) => `${x.sets} × ${x.reps}${x.weight_kg ? ` · ${wOut(x.weight_kg)} ${wUnit()}` : loaded(x) ? ' · set a weight' : ''}`;
const dots = (done, total, label) => `<div class="dots" role="img" aria-label="${label || `${done} of ${total} done`}">${Array.from({ length: Math.max(total, 1) }, (_, i) => `<i class="${i < done ? 'on' : ''}"></i>`).join('')}</div>`;
const rowlink = (attrs, label, val, sub, extra = '') => `<button class="rowlink" ${attrs}><span>${label}${sub ? `<span class="sub">${sub}</span>` : ''}</span><span class="val">${val ?? ''}</span>${extra}<i class="chev" aria-hidden="true"></i></button>`;
// What AI is available: the Claude connector (Claude-made content) and/or a browser key (instant extras).
const ai = () => ({ connector: !!(state.data && state.data.claude && state.data.claude.connected), key: !!keyStore.get() });
const anyAI = () => { const a = ai(); return a.connector || a.key; };
const coachNote = (text, title = 'From your coach') => !ai().connector ? '' : `<div class="pencil"><b>${title}</b><span>${esc(text)}</span></div>`;

// Coach changes stay marked until they have been seen (cleared when their screen is opened).
const news = () => {
  if (!ai().connector) return { food: null };
  const d = state.data;
  const t = d.target && d.target.set_by === 'claude' ? `t:${d.target.calories}:${d.target.reason || ''}` : null;
  return { food: t && store.get('seen:food') !== t ? t : null };
};

/* ---------- sign-in and first run ---------- */

function authScreen() {
  const mode = state.authMode;
  const err = state.authError ? `<p class="error" role="alert">${esc(state.authError)}</p>` : '';
  const swap = (to, label) => `<button type="button" class="link" data-action="auth-mode" data-value="${to}">${label}</button>`;
  let inner;
  if (mode === 'forgot') {
    inner = `<div class="stack" style="gap:6px"><h1>Reset your password</h1><p class="muted">Enter your email and we'll send a link.</p></div>
      ${state.forgotSent ? '<p role="status">If an account uses that email, a reset link is on its way. It lasts an hour.</p>' : `${err}<form id="auth" data-mode="forgot">
        <label>Email<input name="email" type="email" autocomplete="username" required></label>
        <button class="go">Send reset link</button>
      </form>`}
      ${swap('login', 'Back to sign in')}`;
  } else if (mode === 'reset') {
    inner = `<div class="stack" style="gap:6px"><h1>Choose a new password</h1><p class="muted">10 characters or more. You'll be signed in after.</p></div>
      ${err}<form id="auth" data-mode="reset">
        <label>New password<input name="password" type="password" autocomplete="new-password" minlength="10" required></label>
        <button class="go">Set password</button>
      </form>
      ${swap('forgot', 'Send me a new link')}`;
  } else {
    const signup = mode === 'signup';
    inner = `<div class="stack" style="gap:6px"><h1>All For One</h1><p class="muted">${signup ? 'Create your account. It is free.' : 'Welcome back.'}</p></div>
      ${native ? (state.data.apple_native ? '<button type="button" class="go" data-action="apple-native">Continue with Apple</button>' : '') : state.data.apple ? '<a class="go" href="/auth/apple?return_to=/">Continue with Apple</a>' : ''}
      ${err}<form id="auth" data-mode="${signup ? 'signup' : 'login'}">
        <label>Email<input name="email" type="email" autocomplete="username" required></label>
        <label>Password${signup ? ', 10 characters or more' : ''}<input name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" minlength="${signup ? 10 : 1}" required></label>
        <button class="go">${signup ? 'Create account' : 'Sign in'}</button>
      </form>
      ${signup ? '' : swap('forgot', 'Forgot your password?')}
      ${swap(signup ? 'login' : 'signup', signup ? 'I already have an account' : 'Create an account')}`;
  }
  return `<div class="auth-page"><main class="auth-card fade">${inner}
    <p class="muted small"><a href="/privacy">Privacy</a></p>
  </main></div>`;
}

function introScreen() {
  const s = state.intro;
  const pick = (key, map) => `<div class="options">${Object.entries(map).map(([k, [title, sub]]) => `<button data-action="intro-pick" data-key="${key}" data-value="${k}" aria-pressed="${s[key] === k}">${title}<small>${sub}</small></button>`).join('')}</div>`;
  const chips = (key, list, label) => `<div class="chips">${list.map((v) => `<button data-action="intro-set" data-key="${key}" data-value="${v}" aria-pressed="${s[key] === v}">${label(v)}</button>`).join('')}</div>`;
  const steps = [
    () => `<h1 tabindex="-1">What matters most right now?</h1>${pick('primary_goal', GOALS)}`,
    () => `<h1 tabindex="-1">Where are you starting from?</h1>${pick('fitness_level', LEVELS)}`,
    () => `<h1 tabindex="-1">How much time do you have?</h1>
      <fieldset class="group"><legend>Per workout</legend>${chips('minutes', [20, 30, 45, 60], (v) => `${v} min`)}</fieldset>
      <fieldset class="group"><legend>Workouts a week</legend>${chips('days_per_week', [2, 3, 4, 5, 6], (v) => v)}</fieldset>
      <button class="go" data-action="intro-next" ${s.minutes && s.days_per_week ? '' : 'disabled'}>Next</button>`,
    () => `<h1 tabindex="-1">What can you train with?</h1><p class="muted">Pick everything you have. Bodyweight is always included.</p>
      <div class="chips">${Object.entries(KIT).map(([k, v]) => `<button data-action="intro-kit" data-value="${k}" aria-pressed="${s.equipment.includes(k)}">${v}</button>`).join('')}</div>
      <button class="go" data-action="intro-next">${s.equipment.length ? 'Next' : 'Just bodyweight'}</button>`,
    () => `<h1 tabindex="-1">Last thing: a few numbers</h1><p class="muted">These set your calorie and body-fat maths. Nothing else uses them.</p>
      <form id="intro" class="stack">
        <div class="choice"><button type="button" data-action="intro-units" data-value="metric" aria-pressed="${s.units === 'metric'}">kg and cm</button><button type="button" data-action="intro-units" data-value="imperial" aria-pressed="${s.units === 'imperial'}">lb and inches</button></div>
        <label class="select">Sex, for the formulas<select name="sex" required><option value="" selected disabled>Choose</option><option value="male">Male</option><option value="female">Female</option></select></label>
        <div class="split"><label>Birth year<input name="birth_year" inputmode="numeric" required placeholder="1990"></label><label>Height (${lUnit()})<input name="height" inputmode="decimal" required></label></div>
        <label>Weight today (${wUnit()})<input name="weight" inputmode="decimal" required></label>
        <button class="go">Build my plan</button>
      </form>`,
  ];
  return `<div class="shell bare fade">
    <div class="top">${s.step ? `<button class="back" data-action="intro-back">${icon('back')}Back</button>` : '<span></span>'}${dots(s.step + 1, steps.length, `Question ${s.step + 1} of ${steps.length}`)}</div>
    <p class="muted">${['Five quick questions and you\'re in.', 'Got it.', 'No wrong answers here.', 'Nearly there.', 'Then I\'ll build your first week.'][s.step]}</p>
    ${steps[s.step]()}
  </div>`;
}

/* ---------- today ---------- */

function greeting(d) {
  if (d.stop) return ['rest', 'Training is paused until you have been checked.'];
  if (d.workout.done_today) return ['cheer', 'Workout done. Enjoy that.'];
  if (!d.streak.checked_in_today && d.streak.days === 0) return ['sleepy', 'A quick check-in stamps today.'];
  if (d.streak.days >= 3) return ['happy', `${d.streak.days} days in a row. Keep it going.`];
  if (d.streak.checked_in_today) return ['happy', 'Today is stamped. Nice.'];
  return ['happy', 'Log anything to stamp today.'];
}

// The stop block: solid, square and first. It stays, across days, until it is acknowledged.
function stopBlock(s, armedLabel) {
  return `<section class="stop" role="alert" aria-labelledby="stop-h">
    <h2 id="stop-h">Stop training until you are checked</h2>
    <p>You reported ${esc(s.symptoms.join(' and ').toLowerCase())} during ${esc(s.day_name)} on ${niceDate(s.date)}. ${esc(s.message)}</p>
    <button data-action="stop-clear">${armedLabel || 'I\'ve been checked, or it passed'}</button>
  </section>`;
}

function anchor(d) {
  const w = d.workout;
  if (w.active) {
    const done = w.active.items.filter((i) => i.done).length;
    return `<section class="anchor" aria-label="Workout in progress"><p class="title">${esc(w.active.day_name)}</p><p class="meta">In progress · ${done} of ${w.active.items.length} done</p>${dots(done, w.active.items.length)}
      <button class="go" data-action="resume">Continue</button></section>`;
  }
  if (w.done_today && d.stop) {
    // Saved, nothing more: no win line, no effort praise, no stamp while a stop message is open.
    return `<p class="muted">${esc(w.done_today.day_name)} was saved with a warning sign.</p>`;
  }
  if (w.done_today) {
    const t = w.done_today;
    return `<section class="anchor done" aria-label="Today's workout"><p class="title">${esc(t.day_name)} done</p>
      <p>${esc(t.win)}</p>
      ${t.effort ? `<p class="meta">Effort ${t.effort} of 10</p>` : ''}
      ${t.kcal ? `<p class="meta">${t.kcal} kcal burned, from Apple Health.</p>` : ''}
      ${stamp('w', t.date)}
      ${t.advice && t.advice.level !== 'stop' ? `<div class="notice" style="grid-column:1/-1">${esc(t.advice.message)}</div>` : ''}
      ${w.next && !d.stop ? `<p class="meta" style="grid-column:1/-1">Next time: ${esc(w.next.name)}</p>` : ''}</section>`;
  }
  if (d.stop) return `<p class="muted">${w.next ? `${esc(w.next.name)} waits` : 'Training waits'} until the warning above is cleared.</p>`;
  if (!w.next) return `<section class="anchor"><p class="title">No plan yet</p><button class="go" data-action="rebuild">Build my plan</button></section>`;
  if (w.week.goal && w.week.done >= w.week.goal) {
    return `<section class="anchor" aria-label="Today"><p class="title">Rest day</p><p class="meta">All ${w.week.goal} workouts are done this week. Recovery is part of the plan.</p>
      <button class="link" data-action="start">Do a bonus session: ${esc(w.next.name)}</button></section>`;
  }
  return `<section class="anchor" aria-label="Today's workout"><p class="title">${esc(w.next.name)}</p>
    <p class="meta">${w.next.exercises.length} exercises · about ${w.next.minutes} min</p>
    <button class="go" data-action="start">Start workout</button></section>`;
}

// Four weeks, Monday first. Check-ins are ringed stamps, workout days are solid ones.
function stampCard(d) {
  const card = d.card || { start: addDays(d.today, -27), days: {} };
  const labels = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  const cells = Array.from({ length: 28 }, (_, i) => {
    const day = addDays(card.start, i);
    const kind = card.days[day];
    const cls = ['day', kind || '', day === d.today ? 'today' : '', day > d.today ? 'future' : ''].join(' ');
    const words = `${longDate(day)}${day === d.today ? ', today' : ''}: ${kind === 'w' ? 'workout' : kind === 'c' ? 'checked in' : day > d.today ? 'still to come' : 'no check-in'}`;
    return `<div class="${cls}" role="listitem" aria-label="${words}">${Number(day.slice(8))}${kind ? stamp(kind, day, state.stamped === day) : ''}</div>`;
  }).join('');
  const w = d.workout.week;
  return `<section class="section" aria-labelledby="card-h">
    <header><h2 id="card-h">Your card</h2><span class="muted">${w.done}${w.goal ? ` of ${w.goal}` : ''} workouts this week</span></header>
    <div class="card-grid">${labels.map((l) => `<span class="dow" aria-hidden="true">${l}</span>`).join('')}<div role="list" aria-label="The last four weeks" style="display:contents">${cells}</div></div>
    <div class="card-foot"><span>${d.streak.days ? `<b>${d.streak.days}</b> ${d.streak.days === 1 ? 'day' : 'days'} in a row` : 'No streak yet'}</span><span>Ringed: checked in · Solid: trained</span></div>
  </section>`;
}

function logRows(d) {
  const log = d.today_log || {};
  const food = log.target_met === true ? 'On target' : log.target_met === false ? 'Missed today' : log.calories != null ? `${log.calories} kcal` : 'Not logged';
  const weight = d.latest.weight ? `${wOut(d.latest.weight.kg)} ${wUnit()}${d.latest.weight.date === d.today ? '' : ` · ${niceDate(d.latest.weight.date)}`}` : 'Not logged';
  return `<section class="section" aria-labelledby="log-h">
    <header><h2 id="log-h">Log today</h2><span class="muted">${d.streak.checked_in_today ? 'Stamped' : 'One entry stamps the day'}</span></header>
    <div class="rows">
      ${rowlink('data-action="sheet" data-value="weight"', 'Weight', weight)}
      ${rowlink('data-action="sheet" data-value="food"', 'Food', food, d.target ? `${d.target.calories} kcal target` : null)}
    </div></section>`;
}

// What Apple Health says about today. The server leaves health out once the last sync is a week old.
function healthCard(d) {
  const h = d.health;
  if (!h) return '';
  const t = h.today || {};
  return `<section class="section" aria-labelledby="health-h"><header><h2 id="health-h">Apple Health</h2><span class="muted">Updated ${ago(h.synced_at)}</span></header>
    <div class="stats three">
      <div class="stat"><b>${healthNum(t.steps)}</b><span>Steps</span></div>
      <div class="stat"><b>${healthNum(t.active_kcal)}</b><span>Active kcal</span></div>
      <div class="stat"><b>${healthNum(t.exercise_minutes)}</b><span>Exercise min</span></div>
    </div></section>`;
}

function todayScreen() {
  const d = state.data;
  const [, line] = greeting(d);
  const review = d.review.latest;
  return `<div class="hello"><div><span class="date">${longDate(d.today)}</span><h1 class="big" tabindex="-1">${d.streak.days ? `Day ${d.streak.days}` : 'Today'}</h1><p class="muted">${line}</p></div></div>
    ${d.stop ? stopBlock(d.stop) : ''}
    ${stampCard(d)}
    ${anchor(d)}
    ${logRows(d)}
    ${healthCard(d)}
    ${review && ai().connector ? `<section class="section" aria-labelledby="rev-h"><header><h2 id="rev-h">Coach review</h2><span class="muted">${niceDate(review.period_end)}</span></header>
      <div class="pencil ${state.reviewOpen ? 'open' : 'clip'}"><p>${esc(review.summary)}</p><span class="by">Next review in ${review.days_until ?? d.review.days_until} days</span></div>
      <button class="link" data-action="review-toggle" aria-expanded="${state.reviewOpen}">${state.reviewOpen ? 'Show less' : 'Read the whole review'}</button></section>` : ''}`;
}

// The Log today sheet: weight and the food check in one place, one thumb.
function sheetContent() {
  const d = state.data;
  const log = d.today_log || {};
  const t = d.target;
  const pct = t && log.calories != null ? Math.round((log.calories / t.calories) * 100) : 0;
  const note = t && t.set_by === 'claude' && t.reason ? coachNote(t.reason, 'Why this target') : '';
  return `<div class="grab" aria-hidden="true"></div>
    <div class="head"><h2 id="sheet-h">Log today</h2><button class="ghost" data-action="sheet-close" aria-label="Close">${icon('close')}</button></div>
    <form id="weight" class="stack" style="gap:8px">
      <div class="row"><label>Weight (${wUnit()})<input name="weight" inputmode="decimal" required value="${d.latest.weight && d.latest.weight.date !== d.today ? wOut(d.latest.weight.kg) : ''}" placeholder="${d.latest.weight ? wOut(d.latest.weight.kg) : ''}" ${state.sheet === 'weight' ? 'autofocus' : ''}></label>
      <button class="primary fit" style="align-self:end">Log</button></div>
      <p class="muted small">${d.latest.weight && d.latest.weight.date === d.today ? `Logged ${wOut(d.latest.weight.kg)} ${wUnit()} today. Log again to correct it.` : 'Same as last time? Just tap Log.'}</p>
    </form>
    <hr class="perf">
    <div class="stack">
      <h3 style="font-weight:700;font-size:1rem">Food</h3>
      ${t ? `<div class="stack" style="gap:6px"><div class="row"><b>${t.calories} kcal target</b><span class="muted small fit">${log.calories != null ? (log.calories > t.calories ? `${log.calories - t.calories} over` : `${t.calories - log.calories} left`) : ''}</span></div><div class="meter${pct > 100 ? ' over' : ''}"><i style="width:${Math.min(100, pct)}%"></i></div></div>${note}
        <div class="choice" role="group" aria-label="Did you eat to your target today?">
          <button data-action="met" data-value="1" aria-pressed="${log.target_met === true}">On target</button>
          <button data-action="met" data-value="0" aria-pressed="${log.target_met === false}">Missed it</button>
        </div>`
      : `<p class="muted small">No calorie target yet, so log the numbers you have. </p><button class="link" data-action="sheet-sub" data-value="${d.goal ? 'calories' : 'goal'}">${d.goal ? 'Choose a calorie target' : 'Set a goal first'}</button>`}
      <form id="day" class="split">
        <label>Calories<input name="calories" inputmode="numeric" value="${log.calories ?? ''}" placeholder="optional"></label>
        <label>Protein (g)<input name="protein_g" inputmode="numeric" value="${log.protein_g ?? ''}" placeholder="optional"></label>
        <button style="grid-column:1/-1">Save numbers</button>
      </form>
    </div>`;
}

function drawSheet() {
  if (!state.sheet || !state.data?.signed_in) { if ($sheet.open) closeSheet(); return; }
  const active = document.activeElement && $sheet.contains(document.activeElement) ? document.activeElement.name : null;
  const keep = $toast.parentElement === $sheet;
  $sheet.innerHTML = sheetContent();
  if (keep) $sheet.append($toast);
  if (!$sheet.open) { $sheet.showModal(); sheetMotion.open(); }
  else if (sheetMotion.closing) sheetMotion.open(); // reopened mid-close: turn around from where it is
  const f = active ? $sheet.querySelector(`[name="${active}"]`) : state.sheet === 'weight' ? $sheet.querySelector('[name="weight"]') : null;
  if (f) f.focus({ preventScroll: true });
}

/* The sheet's motion. A spring (Apple's damping ratio + response) drives its offset, so any
   motion can be grabbed and turned around mid-flight; it always starts from where the sheet is
   and carries the finger's speed. Open and close run along the same path: up from the bottom
   edge, back down to it. The backdrop dims in step with how far up the sheet is. */
function spring(from, to, v0, { damping = 1, response = 0.35 } = {}, onFrame, onDone) {
  const k = (2 * Math.PI / response) ** 2, c = (4 * Math.PI * damping) / response;
  let x = from, v = v0, last = performance.now(), id = 0, stopped = false;
  const tick = (now) => {
    if (stopped) return;
    let dt = Math.min(0.064, (now - last) / 1000); last = now;
    for (; dt > 0; dt -= 1 / 240) { const h = Math.min(dt, 1 / 240); v += (-k * (x - to) - c * v) * h; x += v * h; }
    if (Math.abs(x - to) < 0.5 && Math.abs(v) < 5) { onFrame(to); onDone && onDone(); return; }
    onFrame(x); id = requestAnimationFrame(tick);
  };
  id = requestAnimationFrame(tick);
  return { stop() { stopped = true; cancelAnimationFrame(id); }, get x() { return x; }, get v() { return v; } };
}
// Where a flick would come to rest: UIScrollView's deceleration, as in Designing Fluid Interfaces.
const project = (v, rate = 0.998) => (v / 1000) * rate / (1 - rate);
// Past an edge the sheet follows less and less: resistance, not a wall.
const rubberband = (over, dim, c = 0.55) => (over * dim * c) / (dim + c * Math.abs(over));

const sheetMotion = (() => {
  let y = 0, anim = null, drag = null;
  const m = { closing: false };
  const height = () => $sheet.offsetHeight || innerHeight;
  const paint = (v) => {
    y = v;
    const h = height();
    if (reduced()) { $sheet.style.transform = ''; $sheet.style.opacity = String(Math.max(0, 1 - Math.max(0, v) / h)); }
    else $sheet.style.transform = `translate3d(0, ${v}px, 0)`;
    $sheet.style.setProperty('--dim', String(Math.min(1, Math.max(0, 1 - v / h))));
  };
  const stop = () => { if (anim) { anim.stop(); anim = null; } };
  const to = (target, v0, cfg, done) => {
    stop();
    if (reduced()) { // a short cross-fade in place of the slide
      const from = y, t0 = performance.now();
      let id = 0;
      const step = (now) => {
        const p = Math.min(1, (now - t0) / 180);
        paint(from + (target - from) * p);
        if (p < 1) id = requestAnimationFrame(step); else { anim = null; done && done(); }
      };
      id = requestAnimationFrame(step);
      anim = { stop: () => cancelAnimationFrame(id) };
      return;
    }
    anim = spring(y, target, v0, cfg, paint, () => { anim = null; done && done(); });
  };
  m.open = (v0 = 0, cfg) => { m.closing = false; if (!anim && !drag && y === 0) paint(height()); to(0, v0, cfg); };
  m.close = (v0 = 0, cfg) => {
    if (!$sheet.open || m.closing) return;
    m.closing = true;
    m.was = state.sheet;
    state.sheet = null; // a redraw during the exit must not reopen it
    to(height(), v0, cfg, () => { m.closing = false; $sheet.close(); paint(0); $sheet.style.transform = ''; $sheet.style.opacity = ''; });
  };

  // Drag from the handle or the title bar. Respond on press; follow 1:1 from where it was grabbed.
  $sheet.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.grab, .head') || e.target.closest('button, input, a') || e.button > 0) return;
    stop(); // grabbing mid-flight catches it right where it is
    if (m.closing) { m.closing = false; state.sheet = m.was; }
    drag = { id: e.pointerId, start: e.clientY, base: y, moved: false, hist: [{ t: e.timeStamp, y }] };
    $sheet.setPointerCapture(e.pointerId);
    $sheet.classList.add('dragging');
  });
  $sheet.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    let next = drag.base + (e.clientY - drag.start);
    if (next < 0) next = -rubberband(-next, height()); // pulled above its resting place
    paint(next);
    drag.moved = drag.moved || Math.abs(e.clientY - drag.start) > 4;
    drag.hist.push({ t: e.timeStamp, y: next });
    while (drag.hist.length > 2 && e.timeStamp - drag.hist[0].t > 100) drag.hist.shift();
  });
  const release = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { hist, moved } = drag;
    drag = null;
    $sheet.classList.remove('dragging');
    const a = hist[0], b = hist[hist.length - 1];
    const v = b.t > a.t ? ((b.y - a.y) / (b.t - a.t)) * 1000 : 0; // px/s
    // Choose the outcome from where the flick is heading, not where the finger let go.
    const dismiss = e.type !== 'pointercancel' && moved && y + project(v) > height() * 0.5;
    if (dismiss) m.close(v, { damping: 1, response: 0.3 });
    else to(0, v, Math.abs(v) > 300 ? { damping: 0.8, response: 0.3 } : { damping: 1, response: 0.3 });
  };
  $sheet.addEventListener('pointerup', release);
  $sheet.addEventListener('pointercancel', release);
  // Escape leaves the same way the sheet came in.
  $sheet.addEventListener('cancel', (e) => { e.preventDefault(); m.close(); });
  return m;
})();
const closeSheet = () => sheetMotion.close();

$sheet.addEventListener('close', () => { state.sheet = null; if ($toast.parentElement === $sheet) document.body.append($toast); });
// Tap the dimmed backdrop to dismiss: a click on the dialog element itself but outside its box.
$sheet.addEventListener('click', (e) => {
  if (e.target !== $sheet) return;
  const r = $sheet.getBoundingClientRect();
  if (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right) closeSheet();
});

/* ---------- workout ---------- */

function workoutScreen() {
  const s = state.session;
  const done = s.items.filter((i) => i.done).length;
  return `<div class="shell bare">
    <div class="top"><button class="back" data-action="leave">${icon('back')}Today</button>${dots(done, s.items.length)}<button class="quiet" data-action="cancel-workout">Discard</button></div>
    <div class="stack" style="gap:6px"><h1 tabindex="-1">${esc(s.day_name)}</h1><p class="muted">Tap an exercise to open it. Tap its circle when it is done.</p></div>
    <div>${s.items.map((x) => `<div class="exercise ${x.done ? 'done' : ''}">
      ${demo(x.exercise_id, true, state.heroPos === x.position)}
      <button class="what" data-action="open" data-pos="${x.position}"><b>${esc(x.name)}</b><span>${dose(x)}</span></button>
      <button class="tick" data-action="tick" data-pos="${x.position}" aria-pressed="${x.done}" aria-label="${esc(x.name)} done">${x.done ? stamp('w', `${s.id}${x.position}`, state.stamped === `t${x.position}`) : ''}</button>
    </div>`).join('')}</div>
    <div class="dock"><button class="go" data-action="to-finish">${done === s.items.length ? 'Finish workout' : done ? `Finish with ${done} of ${s.items.length}` : 'Finish'}</button></div>
  </div>`;
}

function stepper(label, field, value, x) {
  const editing = field === 'weight' && state.editWeight === x.position;
  const shown = field === 'weight' ? (x.weight_kg ? wOut(x.weight_kg) : '0') : value;
  const val = editing
    ? `<input class="val" data-edit-weight="${x.position}" inputmode="decimal" value="${x.weight_kg ? wOut(x.weight_kg) : ''}" aria-label="${label}" enterkeyhint="done">`
    : field === 'weight' ? `<button class="val" data-action="edit-weight" data-pos="${x.position}" aria-label="${label}: ${shown}. Tap to type a value">${shown}</button>` : `<span class="val" aria-live="polite" aria-atomic="true">${shown}</span>`;
  return `<div class="stepper"><span id="lbl-${field}">${label}</span><div><button class="pm" data-action="step" data-field="${field}" data-dir="-1" data-pos="${x.position}" aria-label="Less ${label.toLowerCase()}, now ${shown}">${icon('minus')}</button>${val}<button class="pm" data-action="step" data-field="${field}" data-dir="1" data-pos="${x.position}" aria-label="More ${label.toLowerCase()}, now ${shown}">${icon('plus')}</button></div></div>`;
}

// Sets are stamped one at a time; the last one completes the exercise. Kept for this session only.
const setKey = () => `sets:${state.session.id}`;
const setsDone = (x) => { if (x.done) return x.sets; try { return Math.min(x.sets, JSON.parse(sessionStorage.getItem(setKey()) || '{}')[x.position] || 0); } catch { return 0; } };
const saveSets = (pos, n) => { try { const all = JSON.parse(sessionStorage.getItem(setKey()) || '{}'); all[pos] = n; sessionStorage.setItem(setKey(), JSON.stringify(all)); } catch { /* private mode: marks just reset */ } };
function setMarks(x) {
  const n = setsDone(x);
  return `<div class="setmarks" role="group" aria-label="Sets: ${n} of ${x.sets} done">${Array.from({ length: x.sets }, (_, k) => `<button class="mark${k < n ? ' on' : ''}" data-action="set-mark" data-pos="${x.position}" data-value="${k}" aria-pressed="${k < n}" aria-label="Set ${k + 1}${k < n ? ', done' : ''}">${k < n ? stamp('c', `${x.position}s${k}`, state.stamped === `s${x.position}:${k}`) : `<span>${k + 1}</span>`}</button>`).join('')}<span class="setline">${x.done ? 'All sets done' : n ? `Set ${n + 1} of ${x.sets} next` : `${x.sets} sets`}</span></div>`;
}

// Set mode: one exercise at a time, values large, the main action in the thumb zone.
function setScreen() {
  const s = state.session;
  const i = s.items.findIndex((x) => x.position === state.setPos);
  const x = s.items[i];
  const prev = s.items[i - 1], next = s.items[i + 1];
  return `<div class="shell bare setmode">
    <div class="top"><button class="back" data-action="list">${icon('back')}All exercises</button><span class="count">${i + 1} of ${s.items.length}</span></div>
    ${demo(x.exercise_id, false, true)}
    <div class="stack" style="gap:16px">
      <div class="stack" style="gap:4px"><div class="namerow"><h1 tabindex="-1">${esc(x.name)}</h1>${x.done ? stamp('w', `${s.id}${x.position}`, state.stamped === `t${x.position}`) : ''}</div><p class="muted">${x.done ? 'Done. Change the values if you did something different.' : `${x.sets} sets of ${x.reps}${x.weight_kg ? ` at ${wOut(x.weight_kg)} ${wUnit()}` : ''}. Change anything you do differently.`}</p></div>
      ${setMarks(x)}
      <div class="steppers">${stepper('Sets', 'sets', x.sets, x)}${stepper('Reps', 'reps', x.reps, x)}${stepper(`Weight (${wUnit()})`, 'weight', null, x)}</div>
      <details class="howto"><summary>How to do it</summary><ol class="steps">${x.steps.map((t) => `<li>${esc(t)}</li>`).join('')}</ol></details>
    </div>
    <div class="dock">
      ${x.done ? `<button class="go" data-action="set-done" data-pos="${x.position}">${next ? 'Next exercise' : 'Back to the list'}</button>`
        : setsDone(x) < x.sets - 1 ? `<button class="go" data-action="set-mark" data-pos="${x.position}" data-value="${setsDone(x)}">Set ${setsDone(x) + 1} done</button>`
        : `<button class="go" data-action="set-done" data-pos="${x.position}">${next || s.items.some((y) => !y.done && y !== x) ? 'Last set done, next exercise' : 'Last set done, that\'s all of them'}</button>`}
      <div class="row nav">${prev ? `<button class="quiet" data-action="set-go" data-pos="${prev.position}">${icon('prev')}Previous</button>` : '<span></span>'}${x.done ? `<button class="quiet" data-action="tick" data-pos="${x.position}">Not done</button>` : '<span></span>'}${next && !x.done ? `<button class="quiet" data-action="set-go" data-pos="${next.position}" style="justify-content:flex-end">Skip${icon('next')}</button>` : '<span></span>'}</div>
    </div>
  </div>`;
}

// One question at a time: effort first, then how you feel. Warning signs are their own group, and
// picking one shows the stop message at once. Skip never throws a symptom away.
function finishScreen() {
  const f = state.finish;
  const chip = (action, v, on) => `<button data-action="${action}" data-value="${v}" aria-pressed="${on}">${v}</button>`;
  const red = f.symptoms.filter((v) => RED_FLAGS.includes(v));
  const hurt = f.hurt || f.symptoms.length;
  return `<div class="shell bare fade">
    <div class="top"><button class="back" data-action="resume">${icon('back')}Exercises</button></div>
    <h1 tabindex="-1">How hard was that?</h1>
    <div class="scale" role="group" aria-label="Effort from 1 to 10">${Array.from({ length: 10 }, (_, i) => `<button data-action="effort" data-value="${i + 1}" aria-pressed="${f.effort === i + 1}" aria-label="${i + 1}: ${EFFORT[i + 1]}">${i + 1}</button>`).join('')}</div>
    <p class="effort-line" aria-live="polite">${f.effort ? `${f.effort}. ${EFFORT[f.effort]}` : '<span class="muted">1 is a stroll, 10 is everything you had.</span>'}</p>
    ${f.effort ? `<fieldset class="group fade"><legend>How do you feel?</legend><div class="chips">${FEELINGS.map((v) => chip('feeling', v, f.feeling === v)).join('')}</div></fieldset>` : ''}
    ${hurt ? `<fieldset class="group warning-group"><legend>Warning signs</legend><p class="muted small" style="margin-top:-6px">Pick any you had. These mean stop and get checked.</p><div class="chips warning">${RED_FLAGS.map((v) => chip('symptom', v, f.symptoms.includes(v))).join('')}</div></fieldset>
      ${red.length ? `<div class="stop-inline" role="alert">${esc(red.join(' and '))} during exercise should be checked by a doctor before you train again. If it is severe or does not pass, get medical help now.</div>` : ''}
      <fieldset class="group"><legend>Anything sore or tweaked?</legend><div class="chips">${SYMPTOMS.filter((v) => !RED_FLAGS.includes(v)).map((v) => chip('symptom', v, f.symptoms.includes(v))).join('')}</div></fieldset>`
      : '<button class="link" data-action="hurt">Something hurt or felt off?</button>'}
    <div class="dock">
      <button class="go" data-action="finish" ${f.effort ? '' : 'disabled'}>${red.length ? 'Save and see what to do' : f.effort ? 'Save workout' : 'Pick an effort to save'}</button>
      ${f.symptoms.length ? '' : '<button class="quiet" data-action="finish" data-skip="1">Skip the questions and save</button>'}
    </div>
  </div>`;
}

function celebrateScreen() {
  const r = state.result;
  // A stop message is not a moment to celebrate: no stamp flourish, and the advice comes first.
  if (r.advice && r.advice.level === 'stop') {
    return `<div class="shell bare"><h1 tabindex="-1">Workout saved</h1>${stopBlock({ symptoms: state.finish.symptoms.filter((v) => RED_FLAGS.includes(v)), day_name: 'this workout', date: state.data.today, message: r.advice.message }, 'I understand')}
      <p class="muted">This message stays on Today until you say you have been checked.</p>
      <button class="go" data-action="home">Back to Today</button></div>`;
  }
  return `<div class="celebrate">
    ${bigStamp(state.data.today)}
    <h1 tabindex="-1">${esc(r.win)}</h1>
    ${dots(r.week.done, r.week.goal || r.week.done, `${r.week.done} of ${r.week.goal || r.week.done} workouts this week`)}
    ${r.effort_meaning ? `<p class="muted">${esc(r.effort_meaning)}</p>` : ''}
    ${r.advice ? `<div class="notice" style="text-align:left">${esc(r.advice.message)}</div>` : ''}
    <button class="go" data-action="home">Done</button>
  </div>`;
}

/* ---------- train ---------- */

// Finished workouts, newest first: in-app sessions carry the solid stamp, outside ones their own.
function recentWorkouts() {
  const list = state.workouts;
  if (!list) return '';
  const rows = list.slice(0, 20).map((w, i) => {
    if (w.source === 'health') {
      const meta = [niceDate(w.date), `${w.minutes} min`, w.kcal != null ? `${w.kcal} kcal` : null, 'Apple Health'].filter(Boolean).join(' · ');
      return `<div class="hist"><span><b>${esc(Object.hasOwn(ACTIVITY_NAME, w.activity) ? ACTIVITY_NAME[w.activity] : 'Workout')}</b><span class="sub">${meta}</span></span>${labelStamp(Object.hasOwn(ACTIVITY_STAMP, w.activity) ? ACTIVITY_STAMP[w.activity] : 'WORKOUT', w.date, `${w.date}${w.activity}${i}`)}</div>`;
    }
    const meta = [niceDate(w.date), w.effort ? `effort ${w.effort} of 10` : null, w.kcal ? `${w.kcal} kcal` : null].filter(Boolean).join(' · ');
    return `<div class="hist"><span><b>${esc(w.day_name)}</b><span class="sub">${meta}</span></span>${stamp('w', w.date)}</div>`;
  }).join('');
  return `<section class="section" aria-labelledby="done-h"><header><h2 id="done-h">Done lately</h2><span class="muted">Last 30 days</span></header>
    ${rows ? `<div class="rows">${rows}</div>` : '<p class="muted">Finished workouts are stamped here, along with walks and runs from Apple Health.</p>'}</section>`;
}

function trainScreen() {
  const d = state.data;
  const p = state.plan;
  const nextIndex = d.workout.next ? d.workout.next.day_index : -1;
  const stale = store.get('plan-stale');
  const days = p ? p.days.map((day, i) => `<details class="fold" data-keep="day${i}" ${state.open === `day${i}` ? 'open' : ''}>
      <summary class="rowlink" style="grid-template-columns:minmax(0,1fr) auto auto"><span>${esc(day.name)}${i === nextIndex ? '<span class="tag">Next</span>' : ''}<span class="sub">${day.exercises.length} exercises · about ${day.minutes} min</span></span><span></span><i class="chev" aria-hidden="true"></i></summary>
      <div class="inside">${day.exercises.map((x) => `<div class="row"><div class="fit" style="width:52px">${demo(x.exercise_id, true)}</div><div><b>${esc(x.name)}</b><br><span class="muted small">${dose(x)} · ${esc(x.equipment)}</span></div></div>`).join('')}
        ${i !== nextIndex && !d.workout.active && !d.stop ? `<button data-action="start" data-day="${i}">Do this one today</button>` : ''}</div>
    </details>`).join('') : '';
  return `<h1 class="page-title" tabindex="-1">Train</h1>
    ${d.stop ? '<p class="stop-inline">Training is paused. Clear the warning on Today once you have been checked.</p>' : ''}
    ${d.workout.active ? `<section class="anchor"><p class="title">${esc(d.workout.active.day_name)}</p><p class="meta">In progress</p><button class="go" data-action="resume">Continue</button></section>` : ''}
    ${p && p.set_by === 'claude' && p.reason ? coachNote(p.reason, 'Why your plan looks like this') : ''}
    ${stale ? `<div class="notice"><b>Your plan was built from older settings.</b><span>Rebuild it to use your latest time, level and equipment.</span><button class="primary" data-action="rebuild" style="justify-self:start">Rebuild the plan</button></div>` : ''}
    <section class="section" aria-labelledby="week-h"><header><h2 id="week-h">Your week</h2><span class="muted">${d.workout.week.done}${d.workout.week.goal ? ` of ${d.workout.week.goal}` : ''} done</span></header>
      ${days ? `<div class="rows">${days}</div>` : '<p class="muted">No plan yet.</p>'}
      ${p && !stale ? '<button class="link" data-action="rebuild" data-confirm>Rebuild the plan from my profile</button>' : ''}${!p ? '<button class="go" data-action="rebuild">Build my plan</button>' : ''}
    </section>
    ${recentWorkouts()}
    <section class="section"><header><h2>Settings for this plan</h2></header><div class="rows">
      ${rowlink('data-action="sub" data-value="primary_goal"', 'Training focus', GOALS[d.profile.primary_goal]?.[0])}
      ${rowlink('data-action="sub" data-value="minutes"', 'Time per workout', d.profile.minutes ? `${d.profile.minutes} min` : '')}
      ${rowlink('data-action="sub" data-value="days_per_week"', 'Workouts a week', d.profile.days_per_week)}
      ${rowlink('data-action="sub" data-value="equipment"', 'Equipment', d.profile.equipment.length ? `${d.profile.equipment.length} ${d.profile.equipment.length === 1 ? 'item' : 'items'}` : 'Bodyweight')}
    </div></section>`;
}

/* ---------- body ---------- */

// Weight over time. `proj` adds a dashed line from today to where the current calorie target leads.
function chart(points, goal, proj) {
  if (points.length < 2 && !(points.length && proj)) return `<p class="muted small">Log weight on two or more days to see your trend.</p>`;
  const W = 320, H = 140, L = 36, R = 8, T = 10, B = 22;
  const xs = points.map((p) => Date.parse(p.date));
  const ys = points.map((p) => p.v);
  const end = proj ? Math.max(Date.parse(proj.date), xs[xs.length - 1]) : xs[xs.length - 1];
  let lo = Math.min(...ys, goal ?? Infinity, proj ? proj.v : Infinity), hi = Math.max(...ys, goal ?? -Infinity, proj ? proj.v : -Infinity);
  const pad = Math.max(0.5, (hi - lo) * 0.12); lo -= pad; hi += pad;
  const x = (t) => L + ((t - xs[0]) / (end - xs[0] || 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(xs[i]).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const last = points[points.length - 1], lx = x(xs[xs.length - 1]);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Weight from ${niceDate(points[0].date)}: ${points[0].v} to ${last.v} ${wUnit()}${goal != null ? `, goal ${goal}` : ''}${proj ? `, projected ${proj.v} by ${niceDate(proj.date)}` : ''}">
    <line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>
    <text x="0" y="${y(hi - pad) + 4}">${r1(hi - pad)}</text><text x="0" y="${y(lo + pad) + 4}">${r1(lo + pad)}</text>
    ${goal != null ? `<line class="goal" x1="${L}" x2="${W - R}" y1="${y(goal)}" y2="${y(goal)}"/><text x="${L}" y="${y(goal) - 6}">goal ${goal}</text>` : ''}
    ${points.length > 1 ? `<path class="line" d="${path}"/>` : ''}
    ${proj ? `<path class="proj" d="M${lx.toFixed(1)},${y(last.v).toFixed(1)}L${x(Date.parse(proj.date)).toFixed(1)},${y(proj.v).toFixed(1)}"/><circle class="proj" cx="${x(Date.parse(proj.date))}" cy="${y(proj.v)}" r="4"/>` : ''}
    <circle cx="${lx}" cy="${y(last.v)}" r="5.5"/>
    <text x="${L}" y="${H - 4}">${niceDate(points[0].date)}</text><text x="${W - R}" y="${H - 4}" text-anchor="end">${niceDate(new Date(end).toISOString().slice(0, 10))}</text>
  </svg>`;
}

// One line on where the plan leads.
function projectionLine(p, goalWeight) {
  if (!p) return '';
  const pace = p.weekly_change_kg ? `${p.weekly_change_kg > 0 ? 'gaining' : 'losing'} about ${Math.abs(wOut(p.weekly_change_kg))} ${wUnit()} a week` : 'holding steady';
  const land = p.weight_at_goal_date_kg != null ? ` That puts you near ${wOut(p.weight_at_goal_date_kg)} ${wUnit()} on ${niceDate(p.goal_date)}.` : '';
  const reach = goalWeight && p.reach_date ? ` You would reach ${wOut(goalWeight)} ${wUnit()} around ${niceDate(p.reach_date)}, ${p.reach_date.slice(0, 4)}.` : goalWeight && !p.reach_date ? ' At this intake you would not reach your goal weight.' : '';
  return `At ${p.calories} kcal a day you are ${pace}.${land}${reach}`;
}

// The figure: the nearest pre-drawn pencil sketch for body fat and build, front, side and back.
// ?sketch shows the older generated drawing instead.
const SHOW_SKETCH = new URLSearchParams(location.search).has('sketch');
function figureSection(view) {
  const b = state.body;
  const goal = view === 'goal';
  const bf = goal ? b.target_body_fat : b.body_fat;
  const key = pickFigure(b.sex, bf, b.build);
  const build = key.startsWith('D') || key.startsWith('E') ? `, ${BUILDS[b.build || 'muscular'].toLowerCase()} build` : '';
  const art = SHOW_SKETCH
    ? `<div class="sketch">${drawSketch({ sex: b.sex, height_cm: b.height_cm, body_fat: bf, build: b.build, measurements: goal ? b.goal : b.current, tone: b.skin_tone, id: view })}</div>`
    : figureStrip({ sex: b.sex, key, view: state.figView, alt: `${goal ? 'Your goal' : 'You now'}: ${figureLabel(key).toLowerCase()}` });
  return `<section class="section figure-section">${art}
    <p class="muted small">${goal ? `Your goal at ${bf != null ? `${bf}%` : 'your target'} body fat${build}.` : `You now, at ${bf != null ? `${bf}%` : 'an estimated'} body fat${build}.`} The nearest drawing is shown; it changes as you do.</p></section>`;
}

const goalSliders = (b) => `<details class="fold rows" data-keep="shape" ${state.open === 'shape' ? 'open' : ''}><summary class="rowlink"><span>Adjust the goal shape</span><span class="val">${Object.keys(b.overrides).length ? `${Object.keys(b.overrides).length} adjusted` : 'Projected'}</span><i class="chev" aria-hidden="true"></i></summary>
  <div class="inside"><p class="muted small">Projected from your target and the areas you chose. Fine-tune any part (${lUnit()}).${ai().connector ? ' Your coach sees these.' : ''}</p>
  ${SITES.map((s) => `<label>${cap(s)}: <span data-out="${s}">${lOut(b.goal[s])}</span><input type="range" data-action="shape" data-site="${s}" min="${Math.round(b.current[s] * 0.65)}" max="${Math.round(b.current[s] * 1.2)}" step="0.5" value="${b.goal[s]}"></label>`).join('')}
  ${Object.keys(b.overrides).length ? '<button class="link" data-action="shape-reset">Back to the projection</button>' : ''}</div></details>`;

// The last 14 days from Apple Health, newest first. Days the phone had nothing for are left out.
function activityDays(d) {
  const h = d.health;
  if (!h || !h.days.length) return '';
  return `<section class="section" aria-labelledby="act-h"><header><h2 id="act-h">Activity, last 14 days</h2><span class="muted">Apple Health</span></header>
    <table class="days"><thead><tr><th scope="col">Day</th><th scope="col">Steps</th><th scope="col">Active kcal</th><th scope="col">Exercise min</th></tr></thead>
      <tbody>${h.days.map((x) => `<tr><th scope="row">${x.date === d.today ? 'Today' : niceDate(x.date)}</th><td>${healthNum(x.steps)}</td><td>${healthNum(x.active_kcal)}</td><td>${healthNum(x.exercise_minutes)}</td></tr>`).join('')}</tbody></table></section>`;
}

// Now and Goal are separate views: each shows only what belongs to it.
function bodyScreen() {
  const d = state.data, h = state.history, b = state.body;
  const title = '<h1 class="page-title" tabindex="-1">Body</h1>';
  if (!h || !b) return title;
  const view = state.bodyView === 'goal' ? 'goal' : 'now';
  const seg = `<div class="seg" role="group" aria-label="Which body to show"><button data-action="body-view" data-value="now" aria-pressed="${view === 'now'}">Now</button><button data-action="body-view" data-value="goal" aria-pressed="${view === 'goal'}">Goal</button></div>`;
  const head = `<div class="top">${title}${seg}</div>`;
  const proj = d.projection;
  const goalW = d.suggested.target_weight_kg || null;
  const g = d.goal;
  const goalRow = `<div class="rows">${rowlink('data-action="sub" data-value="goal"', 'Goal', g ? `${g.target_body_fat ? `${g.target_body_fat}%` : `${wOut(g.target_weight_kg)} ${wUnit()}`} by ${niceDate(g.target_date)}` : 'Not set')}</div>`;

  if (view === 'goal') {
    if (!b.goal) return `${head}<section class="anchor"><p class="title">No goal yet</p><p class="meta">Set a target and a date, and your goal body appears here.</p><button class="go" data-action="sub" data-value="goal">Set a goal</button></section>`;
    return `${head}
      <div class="stats">
        <div class="stat"><b>${goalW ? `${wOut(goalW)}<small>${wUnit()}</small>` : '–'}</b><span>Goal weight</span></div>
        <div class="stat"><b>${b.target_body_fat != null ? `${b.target_body_fat}<small>%</small>` : '–'}</b><span>Goal body fat</span></div>
      </div>
      <p class="muted small">Target date ${niceDate(b.goal_date)}, ${b.goal_date.slice(0, 4)}.</p>
      ${proj ? `<p>${projectionLine(proj, goalW)}</p>` : ''}
      ${figureSection('goal')}
      ${goalRow}
      ${goalSliders(b)}`;
  }

  const points = h.weights.map((w) => ({ date: w.date, v: wOut(w.kg) }));
  const first = h.weights[0], last = h.weights[h.weights.length - 1];
  const change = first && last && first !== last ? r1(wOut(last.kg) - wOut(first.kg)) : null;
  const bf = d.latest.body_fat;
  const m = d.latest.measurements;
  const needs = d.profile.sex === 'female' ? ['neck', 'waist', 'hips'] : ['neck', 'waist'];
  const needWords = needs.join(', ').replace(/, ([^,]*)$/, ' and $1');
  const since = first ? niceDate(first.date) : '';
  const trend = change == null ? '' : change < 0 ? `Down ${-change} ${wUnit()} since ${since}.` : change > 0 ? `Up ${change} ${wUnit()} since ${since}.` : `Holding steady since ${since}.`;
  const sources = !bf ? `Add your ${needWords} below, or a photo check-in, to get a body-fat figure.`
    : bf.tape != null && bf.photo != null ? `Average of your tape (${bf.tape}%) and ${bf.photos_used} recent photo${bf.photos_used > 1 ? 's' : ''} (${bf.photo}%).`
      : bf.tape != null ? 'From your tape measurements. Photo check-ins refine it.' : `From ${bf.photos_used} recent photo${bf.photos_used > 1 ? 's' : ''}. Your ${needWords} refine it.`;
  const projPoint = proj && proj.weight_at_goal_date_kg != null ? { date: proj.goal_date, v: wOut(proj.weight_at_goal_date_kg) } : null;
  const field = (s) => `<label>${cap(s)}<input name="${s}" inputmode="decimal" placeholder="${b.measured.includes(s) ? lOut(m[s]) : ''}"></label>`;
  return `${head}
    <div class="stats">
      <div class="stat"><b>${last ? `${wOut(last.kg)}<small>${wUnit()}</small>` : '–'}</b><span>Weight${last ? ` · ${niceDate(last.date)}` : ''}</span></div>
      <div class="stat"><b>${bf ? `${bf.pct}<small>%</small>` : '–'}</b><span>Body fat</span></div>
    </div>
    <p class="muted small">${sources}</p>
    <section class="trend" aria-label="Weight trend">${trend ? `<p class="line-note">${trend}</p>` : ''}${chart(points, goalW ? wOut(goalW) : null, projPoint)}
      ${proj ? `<p class="small">${projectionLine(proj, goalW)}</p>` : ''}</section>
    ${figureSection('now')}
    <section class="section" aria-labelledby="tape-h"><header><h2 id="tape-h">Tape measurements</h2><span class="muted">${b.measured.length ? `${b.measured.length} of ${SITES.length} measured` : lUnit()}</span></header>
      <form id="measure" class="rows"><div class="pad">
        <p class="muted small">Your ${needWords} feed the body-fat figure, with your height. Fill in only what you measured today (${lUnit()}).</p>
        <div class="split">${needs.map(field).join('')}</div>
        <details class="howto"><summary>More sites</summary><div class="split" style="margin-top:8px">${SITES.filter((s) => !needs.includes(s)).map(field).join('')}</div></details>
        <button class="primary">Save measurements</button>
        ${h.body_fat.length > 1 ? `<details class="howto"><summary>Tape body-fat history</summary><div class="list">${h.body_fat.slice().reverse().map((p) => `<div><span>${niceDate(p.date)}</span><b>${p.pct}%</b></div>`).join('')}</div></details>` : ''}
      </div></form></section>
    ${activityDays(d)}
    ${photosCard()}
    ${h.weights.length ? `<details class="fold rows" data-keep="weights" ${state.open === 'weights' ? 'open' : ''}><summary class="rowlink"><span>Weight entries</span><span class="val">${h.weights.length}</span><i class="chev" aria-hidden="true"></i></summary><div class="inside"><div class="list">${h.weights.slice().reverse().slice(0, 30).map((w) => `<div><span>${niceDate(w.date)}</span><span class="row fit" style="gap:6px"><b>${wOut(w.kg)} ${wUnit()}</b><button class="link" data-action="del-weight" data-date="${w.date}" data-kg="${w.kg}" aria-label="Delete weight for ${niceDate(w.date)}">Delete</button></span></div>`).join('')}</div></div></details>` : ''}`;
}

// Shrink a photo in the browser before upload: faster, and it drops location data stored in the file.
async function shrink(file, max = 1280) {
  const bitmap = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(bitmap.width * k), height: Math.round(bitmap.height * k) });
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
}

// What the body-photo prompt is told about the person: sex, height, latest weight and the pose.
function bodyContext(pose) {
  const d = state.data || {};
  const p = d.profile || {};
  const w = d.latest && d.latest.weight;
  return [p.sex, p.height_cm && `${p.height_cm} cm`, w && w.kg && `${w.kg} kg`, `${pose} view`].filter(Boolean).join(', ');
}

async function uploadPhoto(input) {
  const file = input.files[0];
  if (!file) return;
  const kind = input.dataset.kind;
  const key = keyStore.get();
  toast(key ? 'Reading your photo…' : 'Uploading…');
  const blob = await shrink(file);
  if (key) {
    // The photo goes only to Anthropic; the server is sent the numbers and nothing else.
    const pose = input.dataset.pose;
    const estimate = await estimatePhoto(key, kind, blob, kind === 'body' ? bodyContext(pose) : '');
    const saved = await api('POST', '/api/photos/estimate', { kind, pose: kind === 'body' ? pose : undefined, estimate });
    if (kind === 'meal') state.mealResult = saved;
    loggedToday();
    await load();
    toast('Read straight away. Only the result is saved.');
    return;
  }
  let res;
  try { res = await wait(fetch(`/api/photos?kind=${kind}${input.dataset.pose ? `&pose=${input.dataset.pose}` : ''}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob })); }
  catch { throw new Error('No connection, so the photo was not uploaded. Try again when you have signal.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Upload failed. Try again.');
  if (kind === 'meal') state.mealResult = data;
  loggedToday();
  await load();
  toast(data.estimate ? 'Read and deleted. Result saved.' : data.kept ? 'Saved privately.' : 'Saved privately until your coach reads it, then deleted.');
}

const estimateLine = (p) => {
  const e = p.estimate;
  if (!e) return 'Awaiting review';
  if (e.unclear) return 'Could not read this photo';
  return p.kind === 'body' ? `About ${e.body_fat_low}–${e.body_fat_high}% body fat` : `${e.name} · about ${e.kcal} kcal`;
};

const gallery = (list) => {
  const shown = list.filter((p) => p.url);
  return shown.length ? `<div class="gallery">${shown.map((p) => `<figure><img src="${esc(p.url)}" alt="${cap(p.pose || 'Progress')} photo from ${niceDate(p.date)}" loading="lazy"><figcaption class="muted small"><span>${niceDate(p.date)} · ${esc(p.pose || '')}</span><button class="link fit" data-action="del-photo" data-photo data-id="${esc(p.id)}" aria-label="Remove the ${esc(p.pose || '')} photo from ${niceDate(p.date)}">Remove</button></figcaption></figure>`).join('')}</div>` : '';
};

function photosCard() {
  const d = state.data;
  if (!d.photo_storage) return '';
  const list = state.photos || [];
  // Photos saved before Claude was connected are kept as pictures; Claude never reviews them.
  const reviewed = list.filter((p) => !p.kept);
  return `<details class="fold rows" data-keep="photos" ${state.open === 'photos' ? 'open' : ''}><summary class="rowlink"><span>Photo check-ins</span><span class="val">${list.length || 'None yet'}</span><i class="chev" aria-hidden="true"></i></summary>
    <div class="inside">
      <p class="muted small">Same spot, same light, same pose each time. ${anyAI() ? `Each photo is read for a rough body-fat range, then deleted; only the result is kept. ${ai().key ? 'Results appear straight away.' : 'Your coach reads them at the next review.'}${list.some((p) => p.kept) ? ' Photos saved before that stay here as pictures until you remove them.' : ''}` : 'Saved privately so you can compare over time.'}</p>
      <div class="row">${['front', 'side', 'back'].map((pose) => `<label class="file">${cap(pose)}<input type="file" accept="image/*" data-upload data-kind="body" data-pose="${pose}" aria-label="Add a ${pose} photo"></label>`).join('')}</div>
      ${gallery(anyAI() ? list.filter((p) => p.kept) : list)}
      ${anyAI() && reviewed.length ? `<div class="list">${reviewed.map((p) => `<div><span><b>${esc(estimateLine(p))}</b><br><span class="muted small">${niceDate(p.date)} · ${p.pose}${p.estimate && p.estimate.notes ? ` · ${esc(p.estimate.notes)}` : ''}</span></span><button class="link fit" data-action="del-photo" data-id="${p.id}" aria-label="Remove the result from ${niceDate(p.date)}">Remove</button></div>`).join('')}</div>` : ''}
    </div></details>`;
}

/* ---------- food ---------- */

const CHAINS = ['Loblaws', 'Real Canadian Superstore', 'No Frills', 'Metro', 'Food Basics', 'Sobeys', 'FreshCo', 'Walmart', 'Costco'];
const DIETS = ['vegetarian', 'vegan', 'pescatarian', 'no dairy', 'no gluten', 'no red meat', 'no pork', 'halal', 'kosher', 'low fat', 'low sodium', 'low sugar'];
const money = (n) => (n == null ? '' : `$${Number(n).toFixed(2)}`);

function foodScreen() {
  const d = state.data;
  const p = d.profile;
  const f = state.food;
  if (!f) return '<h1 class="page-title" tabindex="-1">Food</h1>';
  const plan = f.plan;
  const mr = state.mealResult;
  const t = d.target;
  const fresh = news().food;
  const setupRow = !ai().connector ? '' : `<div class="rows">${rowlink('data-action="sub" data-value="shopping"', 'Shopping setup', p.store ? esc(p.store) : 'Not set', p.store ? `${p.weekly_budget ? `${money(p.weekly_budget)} a week · ` : ''}${p.household} ${p.household === 1 ? 'person' : 'people'}${p.diet.length ? ` · ${p.diet.length} dietary needs` : ''}` : 'Store, budget and dietary needs')}</div>`;
  const calories = `<section class="section" aria-labelledby="cal-h"><header><h2 id="cal-h">Calories</h2>${t && ai().connector ? `<span class="muted">set by ${t.set_by === 'claude' ? 'your coach' : 'you'}</span>` : ''}</header>
    ${t && t.set_by === 'claude' && t.reason ? coachNote(t.reason, fresh ? 'New from your coach' : 'Why this target') : ''}
    <div class="rows">${rowlink('data-action="sub" data-value="calories"', t ? `${t.calories} kcal a day` : 'No target yet', t ? 'Change' : 'Choose one', t && t.protein_g ? `${t.protein_g} g protein` : d.goal ? 'Pick from the suggestions' : 'Set a goal first, then choose a target', fresh ? '<i class="new" aria-label="New"></i>' : '')}</div></section>`;
  const meals = plan ? `<div class="rows">${plan.days.map((day, i) => `<details class="fold" data-keep="meal${i}" ${state.open === `meal${i}` ? 'open' : ''}><summary class="rowlink"><span>${esc(day.day)}</span><span class="val">${Math.round(day.meals.reduce((s, m) => s + (m.kcal || 0), 0))} kcal</span><i class="chev" aria-hidden="true"></i></summary>
      <div class="inside"><div>${day.meals.map((m) => `<div class="meal"><div><small>${esc(cap(m.slot))}</small>${esc(m.name)}${m.ingredients.length ? `<br><span class="muted small">${esc(m.ingredients.join(', '))}</span>` : ''}</div><span class="muted small">${m.kcal ? `${Math.round(m.kcal)} kcal` : ''}${m.protein_g ? `<br>${Math.round(m.protein_g)} g protein` : ''}</span></div>`).join('')}</div></div></details>`).join('')}</div>`
    : `<p class="muted">No meal plan yet. Your coach writes one each week from your target, store prices and budget. Once Claude is connected, ask it to plan your meals.</p>`;
  const spent = plan ? plan.shopping.filter((s) => s.bought).reduce((s, x) => s + (x.est_price || 0), 0) : 0;
  const shopping = plan && plan.shopping.length ? `<section class="section" aria-labelledby="shop-h"><header><h2 id="shop-h">Shopping list</h2><span class="muted">${money(plan.est_cost)}${p.weekly_budget ? ` of ${money(p.weekly_budget)}` : ''}</span></header>
      ${p.weekly_budget ? `<div class="meter${plan.est_cost > p.weekly_budget ? ' over' : ''}"><i style="width:${Math.min(100, Math.round((plan.est_cost / p.weekly_budget) * 100))}%"></i></div>` : ''}
      ${p.weekly_budget && plan.est_cost > p.weekly_budget ? `<div class="notice">This list is about ${money(plan.est_cost - p.weekly_budget)} over your budget.</div>` : ''}
      <div class="rows"><div class="pad" style="padding-block:4px"><div class="list">${plan.shopping.map((s, i) => `<label><span class="row" style="gap:14px"><input type="checkbox" class="fit" data-action="bought" data-index="${i}" ${s.bought ? 'checked' : ''}><span class="${s.bought ? 'bought' : ''}">${esc(s.item)}${s.qty ? ` <span class="muted small">${esc(s.qty)}</span>` : ''}</span></span><span class="muted small">${money(s.est_price)}</span></label>`).join('')}</div></div></div>
      <p class="muted small">Prices are estimates.${spent ? ` ${money(spent)} ticked off so far.` : ''}</p></section>` : '';
  const pr = f.prices;
  const prices = !ai().connector ? '' : `<section class="section" aria-labelledby="price-h"><header><h2 id="price-h">Store prices</h2></header>
      <p class="small">${pr.store ? (pr.items ? `${pr.items} prices on file for ${esc(pr.store)}, last checked ${niceDate(pr.newest)}.` : `No prices on file for ${esc(pr.store)} yet.`) : 'Choose your store in Shopping setup first.'}</p>
      ${pr.refresh_requested ? '<p class="muted small">Refresh requested. Your coach will look up current prices at the next review, or sooner if you ask.</p>'
        : state.confirmRefresh ? '<p class="muted small">This asks Claude to search current flyers and prices for your store. It can take a while and uses your Claude plan.</p><div class="row"><button class="primary" data-action="refresh-go">Yes, look up live prices</button><button data-action="refresh-no">Cancel</button></div>'
        : pr.store ? '<button data-action="refresh-ask" style="justify-self:start">Refresh prices</button>' : ''}
    </section>`;
  const snap = (d.photo_storage || ai().key) && anyAI() ? `<section class="section" aria-labelledby="snap-h"><header><h2 id="snap-h">Snap a meal</h2></header>
      ${mr ? (mr.estimate && !mr.estimate.unclear ? `<div class="pencil"><b>${esc(mr.estimate.name)}</b><span>About ${mr.estimate.kcal} kcal, ${mr.estimate.protein_g} g protein. Confidence: ${esc(mr.estimate.confidence || 'low')}.</span></div><div class="row"><button class="primary" data-action="add-meal" data-kcal="${mr.estimate.kcal}" data-protein="${mr.estimate.protein_g}">Add to today</button><button data-action="clear-meal">Dismiss</button></div>` : `<p class="muted small">${mr.estimate ? 'That photo could not be read as a meal.' : 'Saved. Instant estimates need the API key; until then your coach reviews meal photos.'}</p>`) : '<p class="muted small">Take a photo and get a rough calorie estimate you can add to today.</p>'}
      <label class="file" style="justify-self:start">Take or choose a photo<input type="file" accept="image/*" capture="environment" data-upload data-kind="meal"></label></section>` : '';
  return `<h1 class="page-title" tabindex="-1">Food</h1>
    ${p.store ? '' : setupRow}
    ${calories}
    ${plan && plan.reason ? coachNote(plan.reason, 'About this week\'s meals') : ''}
    ${ai().connector ? `<section class="section" aria-labelledby="meals-h"><header><h2 id="meals-h">This week's meals</h2></header>${meals}</section>` : ''}
    ${ai().connector ? shopping : ''}${snap}${prices}
    ${p.store ? setupRow : ''}`;
}

/* ---------- you: settings as the back of the card ---------- */
// Grouped rows show the current value; tapping one opens a page where a change saves at once.

const SUBS = {
  primary_goal: { title: 'Training focus', note: 'What your workouts are built around.', choices: () => Object.fromEntries(Object.entries(GOALS).map(([k, [t, s]]) => [k, [t, s]])), training: true },
  fitness_level: { title: 'Level', choices: () => LEVELS, training: true },
  minutes: { title: 'Time per workout', choices: () => Object.fromEntries([20, 30, 45, 60, 75, 90].map((n) => [n, [`${n} minutes`]])), training: true, number: true },
  days_per_week: { title: 'Workouts a week', choices: () => Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [n, [`${n} ${n === 1 ? 'workout' : 'workouts'}`]])), training: true, number: true },
  sex: { title: 'Sex', note: 'Used only for the body-fat and energy formulas.', choices: () => Object.fromEntries(Object.entries(SEXES).map(([k, v]) => [k, [v]])) },
  activity: { title: 'Day-to-day activity', note: 'Your movement outside workouts. It sets how many calories you burn on a normal day.', choices: () => Object.fromEntries(Object.entries(ACTIVITY).map(([k, v]) => [k, [v]])) },
  units: { title: 'Units', choices: () => Object.fromEntries(Object.entries(UNITS).map(([k, v]) => [k, [v]])) },
  build: { title: 'Build', note: 'Your figure\'s pose follows your body fat. Build sets how much muscle it carries once you\'re lean.', choices: () => ({ lean: ['Lean'], muscular: ['Muscular'], bodybuilder: ['Bodybuilder'] }) },
  review_cadence: { title: 'Coach review', note: 'How often Claude looks over your data and posts a summary on Today.', choices: () => Object.fromEntries(Object.entries(CADENCE).map(([k, v]) => [k, [v]])) },
};

function youScreen() {
  const d = state.data;
  const p = d.profile;
  const g = d.goal;
  const stale = store.get('plan-stale');
  const on = p.nudge_times.length > 0;
  return `<div class="stack" style="gap:4px"><h1 class="page-title" tabindex="-1">You</h1><p class="muted small">${esc(d.user.email)}</p></div>
    ${stale ? `<div class="notice"><b>Your plan was built from older settings.</b><span>Rebuild it to use your latest choices.</span><button class="primary" data-action="rebuild" style="justify-self:start">Rebuild the plan</button></div>` : ''}
    <section class="section"><header><h2>Goal and training</h2></header><div class="rows">
      ${rowlink('data-action="sub" data-value="goal"', 'Goal', g ? `${g.target_body_fat ? `${g.target_body_fat}%` : `${wOut(g.target_weight_kg)} ${wUnit()}`} by ${niceDate(g.target_date)}` : 'Not set')}
      ${rowlink('data-action="sub" data-value="calories"', 'Calorie target', d.target ? `${d.target.calories} kcal` : 'Not set')}
      ${rowlink('data-action="sub" data-value="primary_goal"', 'Training focus', GOALS[p.primary_goal]?.[0])}
      ${rowlink('data-action="sub" data-value="fitness_level"', 'Level', LEVELS[p.fitness_level]?.[0])}
      ${rowlink('data-action="sub" data-value="minutes"', 'Time per workout', p.minutes ? `${p.minutes} min` : '')}
      ${rowlink('data-action="sub" data-value="days_per_week"', 'Workouts a week', p.days_per_week)}
      ${rowlink('data-action="sub" data-value="equipment"', 'Equipment', p.equipment.length ? `${p.equipment.length} ${p.equipment.length === 1 ? 'item' : 'items'}` : 'Bodyweight')}
    </div></section>
    <section class="section"><header><h2>About you</h2></header><div class="rows">
      ${rowlink('data-action="sub" data-value="sex"', 'Sex', SEXES[p.sex])}
      ${rowlink('data-action="sub" data-value="numbers"', 'Birth year and height', `${p.birth_year ?? ''} · ${lOut(p.height_cm)} ${lUnit()}`)}
      ${rowlink('data-action="sub" data-value="activity"', 'Day-to-day activity', ACTIVITY[p.activity] ? cap(p.activity.replace('_', ' ')) : '')}
      ${rowlink('data-action="sub" data-value="units"', 'Units', UNITS[p.units])}
      ${rowlink('data-action="sub" data-value="build"', 'Build', BUILDS[p.build || 'muscular'])}
      ${rowlink('data-action="sub" data-value="notes"', 'Health notes', p.conditions.length ? `${p.conditions.length}` : 'None')}
    </div></section>
    <section class="section"><header><h2>${ai().connector ? 'Coach and reminders' : 'Reminders'}</h2></header><div class="rows">
      ${rowlink('data-action="sub" data-value="claude"', 'Connect Claude', ai().connector ? 'Connected' : '')}
      ${ai().connector ? rowlink('data-action="sub" data-value="review_cadence"', 'Coach review', CADENCE[p.review_cadence]) : ''}
      ${rowlink('data-action="sub" data-value="reminders"', 'Reminders', on ? p.nudge_times.join(' · ') : 'Off')}
      ${ai().connector ? rowlink('data-action="sub" data-value="shopping"', 'Shopping setup', p.store ? esc(p.store) : 'Not set') : ''}
    </div></section>
    <section class="section"><header><h2>Apple Health</h2></header><div class="rows">${healthRow(d)}</div></section>
    <section class="section"><header><h2>App</h2></header><div class="rows">
      <button class="rowlink" data-action="logout" style="grid-template-columns:1fr"><span>Sign out</span></button>
      <a class="rowlink" href="/privacy"><span>Privacy</span></a>
      ${rowlink('data-action="sub" data-value="delete"', 'Delete account', '')}
    </div>
    <p class="group-note">Exercise photos are from the public-domain Free Exercise DB.</p></section>`;
}

// Inside the iPhone app: connect, or connected with the last sync. On the web: where Health comes from.
function healthRow(d) {
  if (!native) return '<p class="rowline muted">Health comes from the All For One iPhone app.</p>';
  const s = state.healthStatus;
  if (!s) return '<p class="rowline muted">Checking Apple Health…</p>';
  if (!s.available) return '<p class="rowline muted">Apple Health isn\'t available on this device.</p>';
  // The card hides a stale sync; this row still says when it was.
  const synced = d.health?.synced_at || d.health_synced_at;
  if (s.connected) return `<div class="rowline"><span>Connected</span><span class="muted">${synced ? `Last synced ${ago(synced)}` : 'Not synced yet'}</span></div>`;
  return `<button class="rowlink" data-action="health-connect" ${state.healthConnecting ? 'disabled' : ''} style="grid-template-columns:minmax(0,1fr) auto"><span>Connect Apple Health<span class="sub">Steps, activity, weigh-ins and workouts, read only</span></span><i class="chev" aria-hidden="true"></i></button>`;
}

const savedMark = (key) => (state.saved === key ? `<span class="muted small" role="status">${icon('check')} Saved</span>` : '<span role="status"></span>');

function subScreen() {
  const d = state.data;
  const p = d.profile;
  const name = state.sub;
  const back = { today: 'Today', train: 'Train', body: 'Body', food: 'Food', you: 'You' }[state.subFrom || 'you'];
  const head = (title, note) => `<div class="top"><button class="back" data-action="sub-back">${icon('back')}${back}</button>${savedMark(name)}</div>
    <div class="stack" style="gap:6px"><h1 tabindex="-1">${title}</h1>${note ? `<p class="muted">${note}</p>` : ''}</div>`;
  const def = SUBS[name];
  if (def) {
    const cur = String(p[name] ?? (name === 'build' ? 'muscular' : ''));
    return `${head(def.title, def.note)}${def.training ? '<p class="muted small">Changing this marks your plan for a rebuild.</p>' : ''}
      <div class="rows" role="radiogroup" aria-label="${def.title}">${Object.entries(def.choices()).map(([k, [t, s]]) => `<button class="rowlink" role="radio" aria-checked="${cur === String(k)}" data-action="choose" data-field="${name}" data-value="${k}" style="grid-template-columns:minmax(0,1fr) auto"><span>${t}${s ? `<span class="sub">${s}</span>` : ''}</span>${cur === String(k) ? `<span class="tickmark">${icon('check')}</span>` : '<span></span>'}</button>`).join('')}</div>`;
  }
  if (name === 'equipment') {
    return `${head('Equipment', 'Pick everything you can train with. Bodyweight is always included.')}<p class="muted small">Changing this marks your plan for a rebuild.</p>
      <div class="chips">${Object.entries(KIT).map(([k, v]) => `<button data-action="kit" data-value="${k}" aria-pressed="${p.equipment.includes(k)}">${v}</button>`).join('')}</div>`;
  }
  if (name === 'numbers') {
    return `${head('Birth year and height', 'Used for your energy and body-fat maths. Each one saves when you leave the field.')}
      <div class="rows"><div class="pad"><label>Birth year<input data-save="birth_year" inputmode="numeric" value="${p.birth_year ?? ''}" enterkeyhint="done"></label><label>Height (${lUnit()})<input data-save="height_cm" data-conv="length" inputmode="decimal" value="${lOut(p.height_cm)}" enterkeyhint="done"></label></div></div>`;
  }
  if (name === 'shopping') {
    return `${head('Shopping setup', 'Your coach plans meals and the list from these. Each change saves on its own.')}
      <div class="rows"><div class="pad">
        <label class="select">Where you shop<select data-save="store"><option value="">Choose a store</option>${CHAINS.map((c) => `<option ${p.store === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <div class="split"><label>Weekly budget ($)<input data-save="weekly_budget" inputmode="decimal" value="${p.weekly_budget ?? ''}" enterkeyhint="done"></label><label>People to feed<input data-save="household" inputmode="numeric" value="${p.household ?? 1}" enterkeyhint="done"></label></div>
        <label>Postal code, for local flyers<input data-save="postal" value="${esc(p.postal ?? '')}" autocomplete="postal-code" enterkeyhint="done"></label>
      </div></div>
      <fieldset class="group"><legend>Dietary needs</legend><div class="chips">${DIETS.map((x) => `<button data-action="diet" data-value="${x}" aria-pressed="${p.diet.includes(x)}">${cap(x)}</button>`).join('')}</div></fieldset>`;
  }
  if (name === 'goal') {
    const g = d.goal;
    const areas = new Set(g ? g.target_areas : []);
    return `${head('Goal', 'Where you want to be and by when. Your calorie suggestion and the goal shape come from this.')}
      <form id="goal" class="stack">
        <div class="rows"><div class="pad">
          <div class="split"><label>Target body fat (%)<input name="target_body_fat" inputmode="decimal" value="${g?.target_body_fat ?? ''}"></label><label>Target weight (${wUnit()})<input name="target_weight" inputmode="decimal" value="${g?.target_weight_kg ? wOut(g.target_weight_kg) : ''}" placeholder="optional"></label></div>
          <label>Reach it by<input name="target_date" type="date" value="${g?.target_date ?? ''}" min="${d.today}" required></label>
        </div></div>
        <fieldset class="group"><legend>Areas to define</legend><div class="chips" id="areas">${AREAS.map((a) => `<button type="button" data-action="area" data-area="${a}" aria-pressed="${areas.has(a)}">${cap(a === 'calf' ? 'calves' : a)}</button>`).join('')}</div></fieldset>
        <button class="go">${g ? 'Update goal' : 'Set goal'}</button>
      </form>`;
  }
  if (name === 'calories') {
    const s = d.suggested;
    const g = d.goal;
    let body = '';
    if (!s.ready) body = `<p class="muted">Still needed: ${esc(s.missing.join(', '))}.</p>`;
    else if (!g) body = `<p class="muted">You maintain your weight at about ${s.maintenance} kcal a day. Set a goal to get a target.</p><button class="primary" data-action="sub" data-value="goal" style="justify-self:start">Set a goal</button>`;
    else {
      const weekly = s.weekly_change_kg ? `${s.weekly_change_kg > 0 ? '+' : ''}${wOut(s.weekly_change_kg)} ${wUnit()} a week` : 'holding steady';
      body = `<div class="stats"><div class="stat"><b>${s.calories}</b><span>kcal a day · ${weekly}</span></div><div class="stat"><b>${s.maintenance}</b><span>kcal to maintain</span></div></div>
        ${s.target_weight_kg ? `<p class="muted small">Goal weight about ${wOut(s.target_weight_kg)} ${wUnit()}. Protein ${s.protein_g} g a day.</p>` : ''}
        ${s.missing ? `<p class="muted small">Still needed: ${esc(s.missing.join(', '))}.</p>` : ''}
        ${s.warnings.length ? `<div class="notice"><b>This pace is aggressive</b>${s.warnings.map((w) => `<span>${esc(w.message)}</span>`).join('')}${s.safer ? `<span>A safer plan is ${s.safer.calories} kcal a day, reaching the goal around ${niceDate(s.safer.target_date)} ${s.safer.target_date.slice(0, 4)}.</span>` : ''}</div>` : ''}
        <div class="stack" style="gap:10px">${s.safer
          ? `<button class="go" data-action="use-target" data-calories="${s.safer.calories}" data-reason="Safer pace than the timeline asks for">Use the safer ${s.safer.calories} kcal</button><button data-action="use-target" data-calories="${s.calories}" data-reason="Matches the goal timeline, set despite the pace warning">Use ${s.calories} kcal anyway</button>`
          : `<button class="go" data-action="use-target" data-calories="${s.calories}" data-reason="Matches the goal timeline" ${d.target && d.target.calories === s.calories ? 'disabled' : ''}>${d.target && d.target.calories === s.calories ? `${s.calories} kcal is in use` : `Use ${s.calories} kcal`}</button>`}</div>
        <form id="custom-target" class="row"><label>Or set your own (kcal)<input name="calories" inputmode="numeric" required></label><button class="fit" style="align-self:end">Set</button></form>`;
    }
    const hist = state.targets || [];
    const live = hist.find((x) => !x.reverted_at);
    return `${head('Calorie target', d.target ? `In use: ${d.target.calories} kcal a day${ai().connector ? `, set by ${d.target.set_by === 'claude' ? 'your coach' : 'you'}` : ''}.` : 'Choose a daily target from your goal.')}
      ${body}
      ${d.projection ? `<p class="small">${projectionLine(d.projection, s.target_weight_kg)}</p>` : ''}
      ${hist.length ? `<section class="section"><header><h2>History</h2></header><div class="rows"><div class="pad" style="padding-block:4px"><div class="list">${hist.map((t) => `<div><span><b>${t.calories} kcal</b>${t.protein_g ? ` · ${t.protein_g} g protein` : ''}<br><span class="muted small">${niceDate(t.created_at.slice(0, 10))} · set by ${t.set_by === 'claude' ? 'your coach' : esc(t.set_by)}${t.reverted_at ? ' · undone' : ''}${t.reason ? `<br>${esc(t.reason)}` : ''}</span></span>${t === live ? '<button class="link fit" data-action="revert">Undo</button>' : ''}</div>`).join('')}</div></div></div></section>` : ''}`;
  }
  if (name === 'delete') {
    const ok = state.deleteText === 'DELETE';
    return `${head('Delete account', 'Your account, your data and your photos are deleted for good, and Claude loses access. This cannot be undone.')}
      <label>Type DELETE to confirm<input id="delete-confirm" autocomplete="off" autocapitalize="characters" value="${esc(state.deleteText || '')}"></label>
      <button class="go" data-action="delete-account" ${ok ? '' : 'disabled'}>Delete my account</button>`;
  }
  if (name === 'claude') {
    const url = `${location.origin}/mcp`;
    if (ai().connector) return `${head('Connect Claude', 'Claude is your coach: it reads your data, adjusts your plan and targets, and leaves a note for every change.')}
      <p class="small"><b>Connected</b></p>
      <button class="go" data-action="claude-disconnect" style="justify-self:start">Disconnect Claude</button>
      <p class="muted small">Disconnecting hides coach notes, reviews and meal plans. Your target and workout plan stay as they are.</p>
      <section class="section" aria-labelledby="key-h"><header><h2 id="key-h">Instant photo estimates</h2></header>
        <p class="muted small">Your own Anthropic API key, stored only in this browser. Photos are read straight away on your account; nothing is stored.</p>
        <form id="api-key" class="stack"><label>${keyStore.get() ? 'API key saved' : 'API key'}<input type="password" name="key" autocomplete="off" placeholder="${keyStore.get() ? 'Paste a new key to replace it' : 'sk-ant-…'}" required></label>
          <div class="row"><button class="primary">Save key</button>${keyStore.get() ? '<button type="button" data-action="key-remove">Remove key</button>' : ''}</div></form>
      </section>`;
    return `${head('Connect Claude', 'Claude is your coach: it reads your data, adjusts your plan and targets, and leaves a note for every change.')}
      <ol class="steps"><li>In Claude, add a custom connector with the address below.</li><li>When asked, sign in to All For One (Apple or email and password).</li><li>Ask Claude to review your week.</li></ol>
      <code>${esc(url)}</code><button class="primary" data-action="copy" data-text="${esc(url)}" style="justify-self:start">Copy address</button>
      <section class="section" aria-labelledby="key-h"><header><h2 id="key-h">Instant photo estimates</h2></header>
        <p class="muted small">Your own Anthropic API key, stored only in this browser. Photos are read straight away on your account; nothing is stored.</p>
        <form id="api-key" class="stack"><label>${keyStore.get() ? 'API key saved' : 'API key'}<input type="password" name="key" autocomplete="off" placeholder="${keyStore.get() ? 'Paste a new key to replace it' : 'sk-ant-…'}" required></label>
          <div class="row"><button class="primary">Save key</button>${keyStore.get() ? '<button type="button" data-action="key-remove">Remove key</button>' : ''}</div></form>
      </section>`;
  }
  if (name === 'reminders') {
    const on = p.nudge_times.length > 0;
    return `${head('Reminders', 'At most two a day, and only when there is something to do: a workout waiting, or a food check not yet logged.')}
      <form id="nudges" class="stack"><div class="rows"><div class="pad"><div class="split"><label>Workout nudge<input type="time" name="t1" value="${p.nudge_times[0] || '17:30'}" required></label><label>Evening check<input type="time" name="t2" value="${p.nudge_times[1] || '21:00'}" required></label></div></div></div>
        <button class="go">${on ? 'Update times' : 'Turn on reminders'}</button>${on ? '<button type="button" data-action="nudges-off">Turn reminders off</button>' : ''}</form>
      ${native || standalone() ? '' : '<p class="muted small">On iPhone, reminders only work when the app is opened from your Home Screen.</p>'}`;
  }
  if (name === 'notes') {
    return `${head('Health notes', `Conditions and injuries ${ai().connector ? 'your coach should plan' : 'to plan'} around. This is not medical advice, and nothing here is shared outside your account.`)}
      ${p.conditions.length ? `<div class="rows">${p.conditions.map((c, i) => `<div class="rowline"><span>${esc(c)}</span><button class="quiet" data-action="del-condition" data-index="${i}" aria-label="Remove ${esc(c)}">${icon('close')}</button></div>`).join('')}</div>` : ''}
      <form id="condition" class="row"><label>Add one<input name="condition" placeholder="e.g. left knee injury" required maxlength="80"></label><button class="primary fit" style="align-self:end">Add</button></form>`;
  }
  return '';
}

/* ---------- reminders ---------- */

const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// Inside the iPhone app the phone schedules the reminders; there is no web push.
async function enableReminders(times) {
  if (native) {
    const r = await native.call('reminders.set', { times });
    if (!r || !r.granted) throw new Error('Notifications are off for All For One. Turn them on in Settings, then try again.');
    try {
      await api('PUT', '/api/profile', { nudge_times: times });
    } catch (err) {
      // Not saved, so the phone must not keep reminders the account doesn't have.
      await native.call('reminders.set', { times: [] }).catch(() => {});
      throw err;
    }
    return;
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error(standalone() ? 'This device does not support reminders.' : 'Add the app to your Home Screen first, then open it from there.');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are turned off for this app. Allow them in Settings, then try again.');
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const { key } = await api('GET', '/api/push/key');
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw }));
  await api('POST', '/api/push/subscribe', { endpoint: sub.endpoint });
  await api('PUT', '/api/profile', { nudge_times: times });
}

/* ---------- drawing ---------- */

const TABS = { today: ['Today', todayScreen], train: ['Train', trainScreen], body: ['Body', bodyScreen], food: ['Food', foodScreen], you: ['You', youScreen] };

// Which element had focus, described well enough to find its replacement after a redraw.
function focusKey() {
  const el = document.activeElement;
  if (!el || el === document.body || !$app.contains(el)) return null;
  const ds = el.dataset;
  if (ds.editWeight) return '[data-edit-weight]';
  for (const attr of ['action', 'tab', 'save']) {
    if (ds[attr] === undefined) continue;
    let sel = `[data-${attr}="${CSS.escape(ds[attr])}"]`;
    for (const k of ['pos', 'value', 'field', 'dir', 'index', 'area']) if (ds[k] !== undefined) sel += `[data-${k}="${CSS.escape(ds[k])}"]`;
    return sel;
  }
  return el.id ? `#${CSS.escape(el.id)}` : el.name ? `[name="${CSS.escape(el.name)}"]` : null;
}

let lastScreen = null;
function draw() {
  const d = state.data;
  if (!d) { $app.innerHTML = ''; return; }
  const key = focusKey();
  let html, screen;
  if (!d.signed_in) { html = authScreen(); screen = 'auth'; }
  else if (state.view === 'intro') { html = introScreen(); screen = `intro${state.intro.step}`; }
  else if (state.view === 'set' && state.session) { html = setScreen(); screen = `set${state.setPos}`; }
  else if (state.view === 'workout' && state.session) { html = workoutScreen(); screen = 'workout'; }
  else if (state.view === 'finish' && state.session) { html = finishScreen(); screen = 'finish'; }
  else if (state.view === 'celebrate' && state.result) { html = celebrateScreen(); screen = 'celebrate'; }
  else {
    state.view = 'tabs';
    const n = news();
    screen = state.sub ? `sub:${state.sub}` : state.tab;
    html = `<div class="shell">${state.sub ? subScreen() : TABS[state.tab][1]()}</div>
      <nav class="tabs" aria-label="Sections">${Object.entries(TABS).map(([k, [label]]) => `<button data-tab="${k}" ${state.tab === k ? 'aria-current="page"' : ''}>${icon(k)}${label}${k === 'food' && n.food && state.tab !== 'food' ? '<i class="new" aria-label="new from your coach"></i>' : ''}</button>`).join('')}</nav>`;
  }
  $app.innerHTML = html;
  document.body.classList.toggle('bare', state.view !== 'tabs');
  // Keep the place: the same control keeps focus after a redraw; a new screen focuses its heading.
  if (screen !== lastScreen && lastScreen !== null) {
    const h = $app.querySelector('h1[tabindex]');
    if (h && document.activeElement !== h) h.focus({ preventScroll: true });
  } else if (key) {
    const el = $app.querySelector(key);
    if (el) el.focus({ preventScroll: true });
  }
  lastScreen = screen;
  if (state.tab === 'food' && state.view === 'tabs' && !state.sub && news().food) store.set('seen:food', news().food);
  if (state.view === 'set' && state.editWeight != null) { const f = $app.querySelector('[data-edit-weight]'); if (f) { f.focus(); f.select(); } }
  // The stamp hits the card about a fifth of a second into its motion; a short tap lands with it.
  if (state.stamped && !reduced() && $app.querySelector('.landing') && navigator.vibrate) setTimeout(() => navigator.vibrate(12), 200);
  state.stamped = null;
  state.heroPos = null;
}

function render() {
  draw();
  drawSheet();
  mountFigure($app, (v) => { state.figView = v; });
}

// Screen changes slide like pages; tab changes and redraws just swap. No motion under reduced motion.
function move(fn, dir) {
  if (!document.startViewTransition || reduced()) { fn(); return; }
  const root = document.documentElement;
  root.classList.add(dir);
  const t = document.startViewTransition(fn);
  // A quick second tap skips the running transition; its update still runs, so nothing is lost.
  t.ready.catch(() => {});
  t.finished.catch(() => {}).finally(() => root.classList.remove(dir));
}

/* ---------- events ---------- */

const values = (form) => Object.fromEntries(new FormData(form));
const numOrNull = (v) => (v === '' ? null : Number(v));
const streakLine = (base) => () => { const n = state.data.streak.days; return n > 1 ? `${base} ${n} days in a row.` : base; };
// Logging anything stamps today; if today had no stamp yet, it lands with the stamp motion.
const stampToday = () => { if (state.data && !state.data.streak.checked_in_today) state.stamped = state.data.today; };

// Remember which folded row is open, so it stays open when the screen redraws after a save.
document.addEventListener('toggle', (e) => {
  const el = e.target;
  if (!el.dataset || !el.dataset.keep) return;
  if (el.open) state.open = el.dataset.keep;
  else if (state.open === el.dataset.keep) state.open = null;
}, true);

document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  const v = values(form);
  if (form.id === 'auth') {
    const mode = form.dataset.mode;
    const call = mode === 'forgot' ? api('POST', '/api/password/forgot', v).then(() => { state.forgotSent = true; })
      : mode === 'reset' ? api('POST', '/api/password/reset', { token: state.resetToken, password: v.password }).then(() => { state.resetToken = null; history.replaceState(null, '', location.pathname); state.authMode = 'login'; })
      : api('POST', mode === 'signup' ? '/api/signup' : '/api/login', v).then(() => { state.authMode = 'login'; });
    call.then(() => { state.authError = ''; return mode === 'forgot' ? render() : load(); })
      .catch((err) => { state.authError = err.message; render(); });
  } else if (form.id === 'intro') {
    const s = state.intro;
    save(() => api('POST', '/api/onboarding', { primary_goal: s.primary_goal, fitness_level: s.fitness_level, minutes: s.minutes, days_per_week: s.days_per_week, equipment: s.equipment, units: s.units, sex: v.sex, birth_year: Number(v.birth_year), height_cm: lIn(v.height), weight_kg: wIn(v.weight) }), 'Your first week is ready.');
  } else if (form.id === 'day') {
    stampToday();
    save(() => api('POST', '/api/day', { calories: numOrNull(v.calories), protein_g: numOrNull(v.protein_g) }).then(loggedToday), streakLine('Logged.'));
  } else if (form.id === 'weight') {
    stampToday();
    save(() => api('POST', '/api/weight', { kg: wIn(v.weight) }).then(loggedToday), streakLine('Weight logged.'));
  } else if (form.id === 'measure') {
    const out = {};
    for (const s of SITES) if (v[s] !== '' && v[s] != null) out[s] = lIn(v[s]);
    save(() => api('POST', '/api/measurements', { values: out }), 'Measurements saved.');
  } else if (form.id === 'goal') {
    const target_areas = [...form.querySelectorAll('#areas [aria-pressed="true"]')].map((b) => b.dataset.area);
    save(() => api('PUT', '/api/goal', { target_body_fat: numOrNull(v.target_body_fat), target_weight_kg: wIn(v.target_weight), target_date: v.target_date, target_areas }), 'Goal saved.');
  } else if (form.id === 'custom-target') {
    save(() => api('POST', '/api/target', { calories: Number(v.calories), protein_g: state.data.suggested.protein_g, reason: 'Set by hand' }), 'Target set.');
  } else if (form.id === 'nudges') {
    save(() => enableReminders([v.t1, v.t2]), 'Reminders are on.');
  } else if (form.id === 'api-key') {
    const problem = keyProblem(v.key);
    if (problem) return toast(problem, null, true);
    keyStore.set(String(v.key).trim());
    toast('Key saved in this browser.');
    render();
  } else if (form.id === 'condition') {
    save(() => api('PUT', '/api/profile', { conditions: [...state.data.profile.conditions, v.condition] }), ai().connector ? 'Noted. Your coach will plan around it.' : 'Noted.');
  }
});

// Settings fields save themselves when they change.
async function saveField(field, raw, el) {
  const conv = el && el.dataset.conv;
  let value = raw;
  if (conv === 'length') value = lIn(raw);
  else if (['birth_year', 'household'].includes(field)) value = Number(raw);
  else if (field === 'weekly_budget') value = numOrNull(raw);
  await profileChange({ [field]: value }, state.sub || field);
}
async function profileChange(patch, key, training) {
  try {
    state.data.profile = { ...state.data.profile, ...(await api('PUT', '/api/profile', patch)) };
    if (training) store.set('plan-stale', '1');
    state.saved = key;
    clearTimeout(profileChange.t);
    profileChange.t = setTimeout(() => { if (state.saved === key) { state.saved = null; if (state.sub) render(); } }, 1800);
    render();
  } catch (e) { fail(e); render(); }
}
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.save) return saveField(el.dataset.save, el.value, el);
  if (el.dataset.editWeight !== undefined) return commitWeight(el);
  if (el.dataset.action === 'shape') {
    api('PUT', '/api/body', { overrides: state.body.overrides }).then((b) => { state.body = b; }).catch(fail);
  } else if ('upload' in el.dataset) {
    uploadPhoto(el).catch(fail);
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const el = e.target;
  if (el.dataset && (el.dataset.save || el.dataset.editWeight !== undefined)) { e.preventDefault(); el.blur(); }
});
document.addEventListener('focusout', (e) => {
  const el = e.target;
  if (el.dataset && el.dataset.editWeight !== undefined && state.editWeight != null) setTimeout(() => { if (state.editWeight != null && !$app.contains(document.activeElement?.closest('[data-edit-weight]'))) { state.editWeight = null; render(); } }, 0);
});

/* Workout saves go out one at a time, in order. The screen changes at once; if a save fails, the
   change is rolled back and the screen says so. */
let itemQueue = Promise.resolve();
let pendingItems = 0;
function saveItem(body, before) {
  pendingItems += 1;
  const id = state.session.id;
  itemQueue = itemQueue.then(() => api('POST', `/api/workout/${id}/item`, body))
    .then((session) => { pendingItems -= 1; if (!pendingItems && state.session && state.session.id === id) { state.session = { ...session }; render(); } })
    .catch((err) => {
      pendingItems -= 1;
      const item = state.session && state.session.items.find((i) => i.position === body.position);
      if (item) Object.assign(item, before);
      render();
      fail(err);
    });
  return itemQueue;
}
function changeItem(pos, patch) {
  const item = state.session.items.find((i) => i.position === pos);
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k === 'weight_kg' ? 'weight_kg' : k, item[k]]));
  Object.assign(item, patch);
  render();
  saveItem({ position: pos, ...patch }, before);
  return item;
}
function commitWeight(el) {
  const pos = Number(el.dataset.editWeight);
  state.editWeight = null;
  const kg = el.value === '' ? null : Math.max(0, Math.round(wIn(el.value) * 100) / 100) || null;
  changeItem(pos, { weight_kg: kg });
}
const tickToast = () => { const left = state.session.items.filter((i) => !i.done).length; toast(left ? `${left} to go.` : 'That\'s all of them. Finish when ready.'); };

const go = (view, dir = 'push') => move(() => { state.view = view; state.open = null; render(); window.scrollTo(0, 0); }, dir);

// Actions on the workout in progress. Once it is finished or discarded, a late or double tap does nothing.
const SESSION_ACTIONS = new Set(['set-go', 'tick', 'set-mark', 'set-done', 'step', 'to-finish', 'finish', 'cancel-workout']);

async function act(el) {
  const a = el.dataset.action;
  if (SESSION_ACTIONS.has(a) && (!state.session || state.finishing)) return;
  const s = state.intro;
  // First-run questions
  if (a === 'intro-pick') { s[el.dataset.key] = el.dataset.value; return move(() => { s.step += 1; render(); }, 'push'); }
  if (a === 'intro-set') { s[el.dataset.key] = Number(el.dataset.value); return render(); }
  if (a === 'intro-kit') { const k = el.dataset.value; s.equipment = s.equipment.includes(k) ? s.equipment.filter((x) => x !== k) : [...s.equipment, k]; return render(); }
  if (a === 'intro-units') { s.units = el.dataset.value; return render(); }
  if (a === 'intro-next') return move(() => { s.step += 1; render(); }, 'push');
  if (a === 'intro-back') return move(() => { s.step -= 1; render(); }, 'pop');

  // Today
  if (a === 'sheet') { state.sheet = el.dataset.value; return drawSheet(); }
  if (a === 'sheet-close') return closeSheet();
  if (a === 'sheet-sub') { closeSheet(); return move(() => { state.subFrom = state.tab; state.sub = el.dataset.value; render(); window.scrollTo(0, 0); load().catch(fail); }, 'push'); }
  if (a === 'review-toggle') { state.reviewOpen = !state.reviewOpen; return render(); }
  if (a === 'stop-clear') {
    if (!armed(el, 'Tap again to confirm you are cleared to train')) return;
    return save(() => api('PUT', '/api/profile', { stop_cleared: true }), 'Cleared. Ease back in and stop if it returns.');
  }
  if (a === 'met') { stampToday(); return save(() => api('POST', '/api/day', { target_met: el.dataset.value === '1' }).then(loggedToday), el.dataset.value === '1' ? streakLine('On target.') : 'Logged. Tomorrow is a fresh start.'); }

  // Workout
  if (a === 'start') {
    if (state.data.stop) return toast('Training is paused until the warning on Today is cleared.', null, true);
    state.session = await api('POST', '/api/workout/start', el.dataset.day ? { day_index: Number(el.dataset.day) } : {});
    state.finish = { effort: null, feeling: null, symptoms: [], hurt: false };
    return go('workout');
  }
  if (a === 'resume') { state.session = state.session || state.data.workout.active; return go('workout', state.view === 'finish' ? 'pop' : 'push'); }
  if (a === 'leave' || a === 'home') return move(() => { state.view = 'tabs'; state.tab = 'today'; state.sub = null; state.open = null; state.result = null; load().catch(fail); render(); window.scrollTo(0, 0); }, 'pop');
  if (a === 'open' || a === 'set-go') {
    const pos = Number(el.dataset.pos);
    const thumb = a === 'open' && el.parentElement.querySelector('.demo');
    if (thumb) thumb.style.viewTransitionName = 'hero'; // the thumbnail grows into the set-mode photo
    return move(() => { state.setPos = pos; state.editWeight = null; state.view = 'set'; render(); window.scrollTo(0, 0); }, a === 'open' ? 'push' : Number(el.dataset.pos) < state.setPos ? 'pop' : 'push');
  }
  if (a === 'list') { state.heroPos = state.setPos; return go('workout', 'pop'); }
  if (a === 'tick') {
    const pos = Number(el.dataset.pos);
    const item = state.session.items.find((i) => i.position === pos);
    if (!item.done) state.stamped = `t${pos}`;
    changeItem(pos, { done: !item.done });
    if (item.done) tickToast();
    return;
  }
  if (a === 'set-mark') {
    const pos = Number(el.dataset.pos), k = Number(el.dataset.value);
    const item = state.session.items.find((i) => i.position === pos);
    const n = setsDone(item);
    const next = k < n ? k : k + 1; // tapping a stamped set undoes back to it
    if (next >= item.sets && !item.done) { saveSets(pos, item.sets); const b = document.createElement('button'); b.dataset.action = 'set-done'; b.dataset.pos = String(pos); return act(b); }
    if (item.done && next < item.sets) { saveSets(pos, next); return changeItem(pos, { done: false }); }
    if (next > n) state.stamped = `s${pos}:${k}`;
    saveSets(pos, next);
    return render();
  }
  if (a === 'set-done') {
    const pos = Number(el.dataset.pos);
    const items = state.session.items;
    const item = items.find((i) => i.position === pos);
    if (!item.done) { state.stamped = `t${pos}`; changeItem(pos, { done: true }); tickToast(); }
    const after = items.slice(items.indexOf(item) + 1).find((i) => !i.done) || items.find((i) => !i.done);
    const next = item.done && !after ? null : after;
    // A beat to see it done, then on to the next one.
    await new Promise((r) => setTimeout(r, reduced() ? 0 : 280));
    if (next) return move(() => { state.setPos = next.position; state.editWeight = null; render(); window.scrollTo(0, 0); }, 'push');
    state.heroPos = pos;
    return go('workout', 'pop');
  }
  if (a === 'step') {
    const pos = Number(el.dataset.pos);
    const item = state.session.items.find((i) => i.position === pos);
    if (el.dataset.field === 'weight') {
      const step = imperial() ? 5 / LB : 2.5;
      return changeItem(pos, { weight_kg: Math.max(0, Math.round(((item.weight_kg || 0) + Number(el.dataset.dir) * step) * 100) / 100) || null });
    }
    return changeItem(pos, { [el.dataset.field]: Math.max(1, item[el.dataset.field] + Number(el.dataset.dir)) });
  }
  if (a === 'edit-weight') { state.editWeight = Number(el.dataset.pos); return render(); }
  if (a === 'to-finish') { await itemQueue; return go('finish'); }
  if (a === 'effort') { state.finish.effort = Number(el.dataset.value); return render(); }
  if (a === 'symptom') { const v = el.dataset.value; const l = state.finish.symptoms; state.finish.symptoms = l.includes(v) ? l.filter((x) => x !== v) : [...l, v]; return render(); }
  if (a === 'hurt') { state.finish.hurt = true; return render(); }
  if (a === 'feeling') { state.finish.feeling = state.finish.feeling === el.dataset.value ? null : el.dataset.value; return render(); }
  if (a === 'finish') {
    const f = state.finish;
    // Skip drops the questions, never a symptom: anything picked is always sent.
    const body = el.dataset.skip ? { symptoms: f.symptoms } : { effort: f.effort, feeling: f.feeling, symptoms: f.symptoms };
    state.finishing = true;
    try {
      await itemQueue;
      state.result = await api('POST', `/api/workout/${state.session.id}/finish`, body);
      state.session = null;
      loggedToday();
    } finally { state.finishing = false; }
    state.data = await api('GET', '/api/state');
    return go('celebrate');
  }
  if (a === 'cancel-workout') { if (!armed(el, 'Tap again to discard')) return; await api('POST', `/api/workout/${state.session.id}/cancel`, {}); state.session = null; state.view = 'tabs'; toast('Workout discarded.'); return load(); }

  // Body, photos, food, reminders
  if (a === 'body-view') { state.bodyView = el.dataset.value; state.open = null; return render(); }
  if (a === 'shape-reset') { state.body = await api('PUT', '/api/body', { overrides: {} }); return render(); }
  if (a === 'del-photo') return armed(el, 'Tap again to remove') && save(() => api('DELETE', `/api/photo/${el.dataset.id}`), 'photo' in el.dataset ? 'Photo removed.' : 'Result removed.');
  if (a === 'bought') { state.food.plan = await api('POST', '/api/food/bought', { index: Number(el.dataset.index) }); return render(); }
  if (a === 'refresh-ask') { state.confirmRefresh = true; return render(); }
  if (a === 'refresh-no') { state.confirmRefresh = false; return render(); }
  if (a === 'refresh-go') { state.confirmRefresh = false; return save(() => api('POST', '/api/food/refresh', {}), 'Refresh requested.'); }
  if (a === 'add-meal') {
    const log = state.data.today_log || {};
    state.mealResult = null;
    stampToday();
    return save(() => api('POST', '/api/day', { calories: (log.calories || 0) + Number(el.dataset.kcal), protein_g: (log.protein_g || 0) + Number(el.dataset.protein || 0) }).then(loggedToday), 'Added to today.');
  }
  if (a === 'clear-meal') { state.mealResult = null; return render(); }
  if (a === 'key-remove') { keyStore.set(null); toast('Key removed from this browser.'); return render(); }
  if (a === 'nudges-off') return save(async () => { await api('PUT', '/api/profile', { nudge_times: [] }); if (native) await native.call('reminders.set', { times: [] }).catch(() => {}); }, 'Reminders are off.');
  if (a === 'claude-disconnect') { if (!armed(el, 'Tap again to disconnect')) return; await api('POST', '/api/claude/disconnect', {}); state.sub = null; toast('Claude disconnected.'); return load(); }
  if (a === 'del-condition') {
    const before = state.data.profile.conditions;
    await save(() => api('PUT', '/api/profile', { conditions: before.filter((_, i) => i !== Number(el.dataset.index)) }));
    return toast('Removed.', () => api('PUT', '/api/profile', { conditions: before }));
  }

  // You: pages and choices
  if (a === 'auth-mode') { state.authMode = el.dataset.value; state.authError = ''; state.forgotSent = false; return render(); }
  if (a === 'delete-account') {
    if (!armed(el, 'Tap again to delete everything')) return;
    try { await api('POST', '/api/account/delete', { confirm: 'DELETE' }); } catch (e) { return fail(e); }
    keyStore.set(null);
    state.view = 'tabs'; state.sub = null; state.authMode = 'login'; state.deleteText = '';
    return load();
  }
  if (a === 'sub') {
    const from = state.sub ? state.subFrom : state.tab;
    return move(() => { state.subFrom = from; state.sub = el.dataset.value; state.saved = null; render(); window.scrollTo(0, 0); load().catch(fail); }, 'push');
  }
  if (a === 'sub-back') return move(() => { state.sub = null; state.saved = null; render(); window.scrollTo(0, 0); load().catch(fail); }, 'pop');
  if (a === 'choose') {
    const field = el.dataset.field;
    const def = SUBS[field];
    const value = def.number ? Number(el.dataset.value) : el.dataset.value;
    if (state.data.profile[field] === value) return;
    return profileChange({ [field]: value }, field, def.training);
  }
  if (a === 'kit') { const k = el.dataset.value; const l = state.data.profile.equipment; return profileChange({ equipment: l.includes(k) ? l.filter((x) => x !== k) : [...l, k] }, 'equipment', true); }
  if (a === 'diet') { const k = el.dataset.value; const l = state.data.profile.diet; return profileChange({ diet: l.includes(k) ? l.filter((x) => x !== k) : [...l, k] }, 'shopping'); }

  // Everything else
  if (a === 'area') return el.setAttribute('aria-pressed', el.getAttribute('aria-pressed') !== 'true');
  if (a === 'use-target') return save(() => api('POST', '/api/target', { calories: Number(el.dataset.calories), protein_g: state.data.suggested.protein_g, reason: el.dataset.reason }), 'Target set.');
  if (a === 'revert') return save(() => api('POST', '/api/target/revert', {}), 'Change undone.');
  if (a === 'rebuild') {
    if ('confirm' in el.dataset && !armed(el, 'Tap again to replace this week\'s plan')) return;
    if (await save(() => api('POST', '/api/plan/regenerate', {}), 'Plan rebuilt.')) store.set('plan-stale', null), render();
    return;
  }
  if (a === 'del-weight') {
    const { date, kg } = el.dataset;
    await save(() => api('DELETE', `/api/weight/${date}`));
    return toast('Entry deleted.', () => api('POST', '/api/weight', { kg: Number(kg), date }));
  }
  if (a === 'copy') return navigator.clipboard.writeText(el.dataset.text).then(() => toast('Copied.'), () => toast('Copy failed. Select the text and copy it by hand.', null, true));
  if (a === 'apple-native') {
    if (el.disabled) return;
    el.disabled = true;
    try {
      const nonce = newNonce();
      const { id_token, code } = await native.call('apple.signIn', { nonce: await sha256b64url(nonce) });
      await api('POST', '/auth/apple/native', { id_token, code, nonce });
      state.authError = null;
      return await load();
    } catch (e) {
      el.disabled = false;
      if (e === 'cancelled' || (e && e.message === 'cancelled')) return;
      state.authError = e && e.offline ? e.message : e && e.message === 'apple_email_taken' ? 'That email already has an account. Sign in with your password, then try Apple again.' : "Apple sign-in didn't finish. Try again.";
      return render();
    }
  }
  if (a === 'health-connect') {
    if (state.healthConnecting) return;
    state.healthConnecting = true;
    render();
    try {
      const r = await native.call('health.connect');
      state.healthStatus = { available: true, connected: !!(r && r.connected) };
      if (state.healthStatus.connected) toast('Apple Health is connected.');
      else toast('Apple Health was not connected. Allow access in the Health app, then try again.', null, true);
    } catch {
      toast('Apple Health did not open. Try again.', null, true);
    } finally { state.healthConnecting = false; }
    return render();
  }
  if (a === 'logout') { if (!armed(el, 'Tap again to sign out')) return; keyStore.set(null); await api('POST', '/api/logout', {}); state.view = 'tabs'; state.sub = null; return load(); }
}

document.addEventListener('click', (e) => {
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    state.tab = tab.dataset.tab;
    state.sub = null;
    state.open = null;
    render();
    window.scrollTo(0, 0);
    load().catch(fail);
    return;
  }
  const el = e.target.closest('[data-action]');
  if (el && el.type !== 'range' && !(el.type === 'checkbox' && el.dataset.action !== 'bought')) act(el).catch(fail);
});

// Goal-shape sliders: the model follows the thumb; the change is saved when it is released.
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.action !== 'shape') return;
  state.body.goal = { ...state.body.goal, [el.dataset.site]: Number(el.value) };
  document.querySelector(`[data-out="${el.dataset.site}"]`).textContent = lOut(Number(el.value));
  state.body.overrides = { ...state.body.overrides, [el.dataset.site]: Number(el.value) };
  state.bodyView = 'goal';
  state.bodyShown = 'goal';
});

document.addEventListener('input', (e) => {
  if (e.target.id !== 'delete-confirm') return;
  state.deleteText = e.target.value.trim();
  const b = document.querySelector('[data-action="delete-account"]');
  if (b) b.disabled = state.deleteText !== 'DELETE';
});

// The iPhone app hands over Health data on open, on foreground and after connecting. The page posts it with
// the session cookie. Signed out, or before the first load, it is dropped: the app sends it again next time.
// Syncs run one at a time, in the order they arrived, so an older payload can't land after a newer one.
async function syncHealth(detail) {
  if (!state.data || !state.data.signed_in) return;
  try {
    const { health } = await api('POST', '/api/health/sync', detail || {});
    try { native?.post('health.synced', { at: health?.synced_at, id: detail?.sync_id }); } catch { /* the app is not listening */ }
    state.data.health = health;
    state.data.health_synced_at = health?.synced_at ?? state.data.health_synced_at;
    render();
    await load(); // outside workouts change the week's count, the card and the history
  } catch (err) {
    if (!err.offline) fail(err); // no signal: the app sends it again on the next foreground
  }
}
let healthQueue = Promise.resolve();
window.addEventListener('afo-health', (e) => {
  const detail = e.detail;
  healthQueue = healthQueue.then(() => syncHealth(detail));
});

// Links in from email and from Apple land here with a query string.
{
  const q = new URLSearchParams(location.search);
  if (q.get('reset')) { state.resetToken = q.get('reset'); state.authMode = 'reset'; }
  const msg = { apple: "Apple sign-in didn't finish. Try again.", apple_email_taken: 'That email already has an account. Sign in with your password, then try Apple again.' }[q.get('auth_error')];
  if (msg) state.authError = msg;
  if (msg) history.replaceState(null, '', location.pathname);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

load().catch(() => { $app.innerHTML = '<div class="auth-page"><main class="auth-card"><h1>All For One</h1><p class="error">The app could not reach its server. Check your connection, then reload.</p><button class="go" id="reload">Reload</button></main></div>'; document.getElementById('reload').addEventListener('click', () => location.reload()); });
