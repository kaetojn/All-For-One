// Dev only: stands in for the iPhone app's bridge. The dev server serves it at /dev-fake-native.js only with
// --fake-native. It lives outside public/ so it never deploys.
const log = (name, args) => console.info('afoNative', name, args);
const iso = (d) => d.toISOString();
const ymd = (d) => d.toISOString().slice(0, 10);

function sample() {
  const now = new Date();
  const days = Array.from({ length: 14 }, (_, i) => ({ date: ymd(new Date(now - i * 864e5)), steps: 6000 + i * 311, active_kcal: 400 + i * 9, exercise_minutes: 20 + (i % 5) * 6 }));
  const start = new Date(now - 36e5);
  return { days, weights: [{ date: ymd(now), kg: 82.4 }], workouts: [{ uuid: 'FAKE-WALK-1', activity: 'walking', start: iso(start), end: iso(new Date(+start + 40 * 6e4)), kcal: 160 }], deleted_workouts: [], sync_id: crypto.randomUUID() };
}

let connected = false;

window.afoNative = {
  platform: 'ios',
  version: '1.0',
  key: null,
  async call(name, args) {
    log(name, args);
    if (name === 'health.status') return { available: true, connected };
    if (name === 'health.connect') {
      connected = true;
      setTimeout(() => window.dispatchEvent(new CustomEvent('afo-health', { detail: sample() })), 0);
      return { connected: true };
    }
    if (name === 'reminders.set') return { granted: true };
    if (name === 'apple.signIn') throw new Error('cancelled');
    return {};
  },
  post(name, args) {
    log(name, args);
    if (name === 'key.set') window.afoNative.key = (args && args.key) || null;
    // Like the app: signed out, Health is disconnected and the sync forgotten.
    if (name === 'health.reset') connected = false;
    // Like the app: once the page is signed in, it gets the data again while connected.
    if (name === 'health.ready' && connected) setTimeout(() => window.dispatchEvent(new CustomEvent('afo-health', { detail: sample() })), 0);
  },
};
