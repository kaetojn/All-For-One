// The local preview's stand-in for the iPhone bridge, and that it never ships with the site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');

test('the fake bridge accepts health.reset and an empty reminders.set', async () => {
  const events = [];
  globalThis.window = { dispatchEvent: (e) => events.push(e) };
  const info = console.info;
  console.info = () => {};
  try {
    await import('../scripts/dev-fake-native.js');
    const n = globalThis.window.afoNative;
    assert.deepEqual(await n.call('health.connect'), { connected: true });
    await new Promise((r) => setTimeout(r, 0)); // connecting sends sample data on the next tick
    assert.equal(events.length, 1);
    assert.equal((await n.call('health.status')).connected, true);
    n.post('health.reset');
    n.post('health.reset');
    assert.equal((await n.call('health.status')).connected, false);
    assert.deepEqual(await n.call('reminders.set', { times: [] }), { granted: true });
  } finally {
    console.info = info;
    delete globalThis.window;
  }
});

test('the fake bridge is not in public/, so it never deploys', () => {
  assert.equal(existsSync(join(root, 'public', 'dev-fake-native.js')), false);
});

async function devServer(args) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [join(root, 'scripts', 'dev-server.js'), '--port', String(port), ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { if (String(d).includes(`:${port}`)) resolve(); });
    child.on('exit', (code) => reject(new Error(`dev server exited ${code}`)));
  });
  const get = async (path) => { const r = await fetch(`http://localhost:${port}${path}`); return { status: r.status, text: await r.text() }; };
  return { get, stop: () => child.kill() };
}

test('the dev server serves the fake bridge only with --fake-native', async () => {
  const plain = await devServer([]);
  try {
    assert.equal((await plain.get('/dev-fake-native.js')).status, 404);
    assert.ok(!(await plain.get('/')).text.includes('dev-fake-native'));
  } finally { plain.stop(); }
  const fake = await devServer(['--fake-native']);
  try {
    const js = await fake.get('/dev-fake-native.js');
    assert.equal(js.status, 200);
    assert.ok(js.text.includes('window.afoNative'));
    assert.ok((await fake.get('/')).text.includes('<script src="/dev-fake-native.js"></script>'));
  } finally { fake.stop(); }
});
