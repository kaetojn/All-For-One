// Set a new password for the app's owner, for when the old one is forgotten.
//
//   node scripts/reset-password.js            the live app (Cloudflare D1)
//
// It shows the account's email, asks for a new password twice (nothing is shown as you type), and
// writes only the new salted hash to the database. Devices already signed in stay signed in, and the
// Claude connector keeps working: its tokens are separate.
//
// It talks to the database through Cloudflare's wrangler CLI. The first time, wrangler opens a
// browser to sign in to Cloudflare (or set CLOUDFLARE_API_TOKEN). Nothing here is stored or sent
// anywhere else.

import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { hashPassword, randomToken } from '../worker/auth.js';

const DATABASE = 'all-for-one';
const WRANGLER = 'wrangler@4.162.0';
const MIN_LENGTH = 10; // the same rule as sign-up

// The SQL for a reset: a new salt and hash for the one account.
export async function resetStatement(password) {
  if (String(password).length < MIN_LENGTH) throw new Error(`Use a password of at least ${MIN_LENGTH} characters.`);
  const salt = randomToken(16);
  const hash = await hashPassword(password, salt);
  return `UPDATE users SET pass_hash = '${hash}', salt = '${salt}'`;
}

function d1(sql) {
  try {
    const out = execFileSync('npx', ['--yes', WRANGLER, 'd1', 'execute', DATABASE, '--remote', '--json', '--command', sql], { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] });
    return JSON.parse(out);
  } catch {
    throw new Error(`Could not reach the database. If Cloudflare asked you to sign in, run:\n  npx ${WRANGLER} login\nthen run this again. Nothing was changed.`);
  }
}

// Read a line without echoing it.
function askHidden(question) {
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    rl.question(question, (answer) => { rl.close(); process.stdout.write('\n'); done(answer); });
  });
}

async function main() {
  console.log('Looking up the account…');
  const rows = d1('SELECT email FROM users')[0].results;
  if (!rows.length) { console.log('There is no account yet. Open the app to create one.'); return; }
  console.log(`Account: ${rows[0].email}`);
  const first = await askHidden(`New password (${MIN_LENGTH} or more characters): `);
  const again = await askHidden('Type it again: ');
  if (first !== again) { console.log('The two passwords did not match. Nothing was changed.'); process.exitCode = 1; return; }
  d1(await resetStatement(first));
  console.log(`Done. Sign in as ${rows[0].email} with the new password.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
