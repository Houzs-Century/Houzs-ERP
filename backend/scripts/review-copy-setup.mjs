#!/usr/bin/env node
/* Prepares the app-store review copy's database and secrets, from the owner's Mac.
   It prints no password, key or database address. The order of steps is in
   docs/modules/store-review-copy.md.

   MODE=plan (default) says what the step would do. It reads the database in
   read-only transactions; nothing is changed.
   MODE=rehearse (STEP=archive) runs the whole move and its proofs, then ROLLBACK.

   STEP=archive (default)  moves the database's earlier content into its own
                           schema and shuts it (review-copy/archive.sql), and
                           makes the login review_app. Nothing is deleted.
                           CONFIRM="MOVE EARLIER CONTENT ASIDE"
   STEP=secrets            Hyperdrive config, the Worker's three secrets and
                           three GitHub secrets. CONFIRM="STORE THE REVIEW SECRETS"
   STEP=switch-on          sets STORE_REVIEW_COPY_EMAIL on the Pages project.
                           CONFIRM="SWITCH THE REVIEW COPY ON"
   STEP=switch-off         removes it. CONFIRM="SWITCH THE REVIEW COPY OFF"
   STEP=reverse            review-copy/reverse.sql: puts the earlier content back.
                           CONFIRM="PUT EARLIER CONTENT BACK"

   The database is reached through Supabase's Management API with the owner's own
   access token, for the one project in REVIEW_PROJECT_REF, whose name is read
   back before anything. Each request is one explicit transaction. Nothing secret
   is written to disk for a request, and the Supabase CLI is not used.

   STEP=check              read-only: who can enter the moved content, and
                           whether review_app signs in. No phrase.

   Settings:
     REVIEW_PROJECT_REF        the one project this run may touch
     SUPABASE_ACCESS_TOKEN     a Supabase personal access token; never typed into
                               a chat, revoked when the set-up is done
     REVIEW_ADMIN_DATABASE_URL optional: send the SQL over this admin address
                               instead. Never typed into a chat.
     REVIEW_POOLER_HOST        optional: the session pooler host, when the API
                               does not say it
     REVIEW_ACCOUNT_EMAIL      the review sign-in address (secrets, switch-on)
     REVIEW_DENY_PROJECT_REFS  further projects to refuse; production and staging
                               are always refused.

   Passwords this makes are kept in ~/.houzs-review (owner-only files): the
   database login's, and the reviewer's, which the store form needs.

   STEP=secrets and switch-on/off also need a signed-in wrangler; secrets needs gh.
   The Cloudflare account is the account_id of backend/wrangler.toml.

   RE-RUN: rehearse leaves nothing. archive refuses once the content has been
   moved. secrets keeps the two passwords and the Hyperdrive config, and replaces
   the Worker's signing keys. switch-on sets the same value again, switch-off
   says it is already off. reverse refuses when there is nothing to put back. */
import postgres from 'postgres';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pgSslMode } from './lib/pg-ssl-mode.mjs';
import {
  accountIdFrom, adminTarget, appPasswordHash, deniedRefs, listedProject, namedTarget, newKey, newPassword,
  poolerAddress, projectPoolerHost, queryRows, scramVerifier, scrub, serviceKeyFor, supabaseApi,
} from './lib/review-copy-target.mjs';
import {
  archiveTransaction, failingProbe, movedCheckTransaction, reverseTransaction, reversedCheckTransaction,
  rollbackProbe, stateTransaction, surveyTransaction,
} from './lib/review-copy-sql.mjs';

const MODE = (process.env.MODE || 'plan').toLowerCase();
const APPLY = MODE === 'apply';
const REHEARSE = MODE === 'rehearse';
const STEP = (process.env.STEP || 'archive').toLowerCase();
const PHRASES = {
  archive: 'MOVE EARLIER CONTENT ASIDE',
  secrets: 'STORE THE REVIEW SECRETS',
  'switch-on': 'SWITCH THE REVIEW COPY ON',
  'switch-off': 'SWITCH THE REVIEW COPY OFF',
  reverse: 'PUT EARLIER CONTENT BACK',
  check: null,
};
const phrase = PHRASES[STEP];
if (phrase === undefined) { console.error(`STEP must be one of: ${Object.keys(PHRASES).join(', ')}`); process.exit(2); }
if (REHEARSE && STEP !== 'archive') { console.error('MODE=rehearse is for STEP=archive only'); process.exit(2); }
if (APPLY && phrase && process.env.CONFIRM !== phrase) {
  console.error(`MODE=apply STEP=${STEP} requires CONFIRM="${phrase}"`);
  process.exit(2);
}

const WORKER = 'houzs-erp-review';
const REPO = 'Houzs-Century/Houzs-ERP';
const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND = join(HERE, '..');
const PAGES_DIR = process.env.REVIEW_PAGES_DIR || join(BACKEND, '..', 'frontend');
const PAGES_PROJECT = 'houzs-erp';
const SWITCH = 'STORE_REVIEW_COPY_EMAIL';
const PRIVATE = process.env.REVIEW_PRIVATE_DIR || join(homedir(), '.houzs-review');
const say = (m) => console.log(m);
const hidden = [];

function keep(name, make) {
  mkdirSync(PRIVATE, { recursive: true, mode: 0o700 });
  chmodSync(PRIVATE, 0o700);
  const file = join(PRIVATE, name);
  if (!existsSync(file)) writeFileSync(file, `${make()}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  const value = readFileSync(file, 'utf8').trim();
  hidden.push(value);
  return value;
}

function run(command, args, { input, env, cwd = BACKEND } = {}) {
  // The token, the admin address and the review address stay in this process.
  const inherited = { ...process.env, ...env };
  delete inherited.SUPABASE_ACCESS_TOKEN;
  delete inherited.REVIEW_ADMIN_DATABASE_URL;
  delete inherited.REVIEW_ACCOUNT_EMAIL;
  const done = spawnSync(command, args, { input, cwd, env: inherited, encoding: 'utf8', timeout: 300_000, maxBuffer: 20_000_000 });
  if (done.status !== 0) {
    const words = scrub(`${done.stdout ?? ''}\n${done.stderr ?? ''}\n${done.error?.message ?? ''}`, [...hidden, input]);
    const lines = words.trim().split('\n');
    // Both ends: the CLI puts the error first and may follow it with the whole file.
    const shown = lines.length > 16 ? [...lines.slice(0, 6), '...', ...lines.slice(-10)] : lines;
    throw new Error(`${command.split('/').pop()} failed:\n${shown.join('\n')}`);
  }
  return done.stdout ?? '';
}

/* REVIEW_WRANGLER_CLI and REVIEW_GH put fakes here in a test. */
const wranglerCli = () => process.env.REVIEW_WRANGLER_CLI
  || join(dirname(createRequire(import.meta.url).resolve('wrangler/package.json')), 'wrangler-dist', 'cli.js');
function wrangler(args) {
  return run(process.execPath, ['--require', join(HERE, 'lib', 'wrangler-argv.cjs'), wranglerCli(), '__ARGS_ON_STDIN__'], {
    input: JSON.stringify(args),
    env: { WRANGLER_WRITE_LOGS: 'false', WRANGLER_SEND_METRICS: 'false', FORCE_COLOR: '0' },
  });
}
/* A Pages command takes its value, or the answer to its question, on standard input.
   frontend/wrangler.toml names no account, so the backend's is passed: without it a
   login that sees several accounts cannot run these at all. */
const pages = (account, args, input) => run(process.execPath, [wranglerCli(), 'pages', 'secret', ...args, '--project-name', PAGES_PROJECT], {
  input, cwd: PAGES_DIR,
  env: { CLOUDFLARE_ACCOUNT_ID: account, WRANGLER_WRITE_LOGS: 'false', WRANGLER_SEND_METRICS: 'false', FORCE_COLOR: '0' },
});
/* `secret put` reads the value from standard input, so it cannot use the preload. */
function workerSecret(name, value) {
  run(process.execPath, [wranglerCli(), 'secret', 'put', name, '--env', 'review'], { input: value, env: { WRANGLER_WRITE_LOGS: 'false' } });
  say(`Worker secret ${name}: stored.`);
}
const gh = (args, input) => (process.env.REVIEW_GH
  ? run(process.execPath, [process.env.REVIEW_GH, ...args, '--repo', REPO], { input })
  : run('gh', [...args, '--repo', REPO], { input }));
const supabase = (path, body) => supabaseApi(process.env.SUPABASE_ACCESS_TOKEN, path, body);

/* A database is something that runs one file, one transaction, and hands back the rows of its last answer. */
const viaAddress = (url) => async (sql) => {
  const db = postgres(url, { ssl: pgSslMode(url), prepare: false, max: 1, onnotice: (n) => say(`database: ${n.message}`) });
  try {
    const result = await db.unsafe(sql);
    const sets = Array.isArray(result[0]) ? result : [result];
    return [...(sets.filter((rows) => rows.length).pop() ?? [])];
  } finally { await db.end(); }
};
const viaApi = (ref) => async (sql) => queryRows(await supabase(`/v1/projects/${ref}/database/query`, { query: sql }));

async function report(send, sql) {
  const [row] = await send(sql);
  if (!row?.report) throw new Error('the database answered without the report asked for');
  return JSON.parse(row.report);
}

async function survey(send) {
  const found = await report(send, surveyTransaction());
  say(`  earlier content already moved: ${found.moved ? 'yes (STEP=check repeats the closing checks)' : 'no'}`);
  say(`  tables per schema: ${found.tables.join(', ') || 'none'}`);
  say(`  extensions: ${found.extensions.join(', ')}`);
  say(`  other roles with their own grant, which would lose it: ${found.others.join(', ') || 'none'}`);
  say(`  pg_cron installed: ${found.cron ? 'yes, check its jobs before applying' : 'no'}`);
}

/* Before anything that writes: this route must really keep a file in one transaction. */
async function proveTransactions(send) {
  const names = [0, 1].map(() => `review_probe_${randomBytes(6).toString('hex')}`);
  const [failing, rolledBack] = names;
  let refused = '';
  try { await send(failingProbe(failing)); } catch (err) { refused = err.message; }
  if (!/division by zero/i.test(refused)) {
    throw new Error(`the probe that must fail did not fail as expected${refused ? `: ${refused}` : ''}; nothing else was sent`);
  }
  await send(rollbackProbe(rolledBack));
  const { left } = await report(send, stateTransaction(names));
  if (left.length) throw new Error(`this route does not keep a file in one transaction: ${left.join(', ')} was left behind (an empty schema; drop it). Nothing else was sent`);
}

const archiveFile = () => readFileSync(join(HERE, 'review-copy', 'archive.sql'), 'utf8');

async function rehearse(send) {
  await proveTransactions(send);
  const before = await report(send, stateTransaction());
  const verifier = scramVerifier(newPassword());
  hidden.push(verifier);
  const moved = await report(send, archiveTransaction({ file: archiveFile(), verifier, rollback: true }));
  const after = await report(send, stateTransaction());
  if (JSON.stringify(after) !== JSON.stringify(before)) throw new Error('the rehearsal did NOT roll back; look at the database before doing anything else');
  say(`  ${Object.keys(moved.counts).length} tables counted before and after, same rows; the closing proofs passed`);
  if (moved.stayed.length) say(`  extensions that would stay with the earlier content: ${moved.stayed.join(', ')}`);
  say('Rehearsed and rolled back: nothing was changed.');
}

async function copyPooler(target) {
  if (process.env.REVIEW_POOLER_HOST) return poolerAddress(process.env.REVIEW_POOLER_HOST);
  return poolerAddress(projectPoolerHost(await supabase(`/v1/projects/${target.ref}/config/database/pooler`), target.ref));
}

/* The login itself, with the stored password, the way the copy will use it. */
function appAddress(target, pooler, password) {
  const address = new URL('postgres://placeholder');
  address.hostname = pooler.host;
  address.port = pooler.port;
  address.pathname = `/${pooler.database}`;
  // The pooler names it "<role>.<project>".
  address.username = pooler.local || !target.pooler ? 'review_app' : `review_app.${target.ref}`;
  address.password = password;
  return address.toString();
}

async function signIn(address) {
  const db = postgres(address, { ssl: pgSslMode(address), prepare: false, max: 1, onnotice: () => {} });
  try {
    const [me] = await db`
      SELECT current_user AS who,
             (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = current_user::regrole) AS memberships`;
    return me.who === 'review_app' && me.memberships === 0;
  } finally { await db.end(); }
}

/* After a write that did not answer as expected: does the database hold a move?
   null when it cannot be read. A refusal from the database itself needs no
   reading, so it is thrown on as it is. */
async function movedAfter(send, err) {
  if (err.refused || err.severity) throw err;
  try {
    return (await report(send, stateTransaction())).moved;
  } catch {
    return null;
  }
}

const firstLine = (err) => scrub(err.message, hidden).split('\n')[0];
const UNKNOWN = 'UNKNOWN whether it happened: the database could not be read afterwards. Run MODE=plan and read the "already moved" line before anything else. If it says yes after a move, run STEP=check to finish the checks.';
const STILL_RUNNING = 'If the answer was only lost it may still be running: wait a few minutes and run MODE=plan again before anything else. If the plan of a move then says "already moved: yes", run STEP=check to finish the checks.';

/* The closing checks on a moved database. `counts` is null when there is nothing to compare with. */
async function checkMoved(send, target, pooler, password, counts) {
  let now;
  try {
    now = await report(send, movedCheckTransaction());
  } catch (err) {
    throw new Error(`MOVED BUT NOT CHECKED: ${err.message}. Run STEP=check to finish the checks; STEP=reverse undoes the move.`);
  }
  const problems = [...now.entry];
  if (!now.there) problems.push('the archived schema is not there');
  if (counts && JSON.stringify(now.counts) !== JSON.stringify(counts)) problems.push('the row counts per table differ from before');
  say(`  ${Object.keys(now.counts).length} tables counted${counts ? ' before and after' : ''}`);
  const address = appAddress(target, pooler, password);
  hidden.push(address);
  try {
    if (!(await signIn(address))) problems.push('the review_app login is not as expected');
  } catch (err) {
    problems.push(`review_app could not sign in through ${pooler.local ? 'this machine' : 'the pooler'} (${err.code ?? 'no answer'})`);
  }
  if (problems.length) throw new Error(`moved, but the check failed: ${problems.join('; ')}. STEP=reverse undoes it.`);
}

async function archive(send, target, pooler) {
  await proveTransactions(send);
  const password = keep('database-password', () => newPassword());
  const verifier = scramVerifier(password);
  hidden.push(verifier);
  const before = await report(send, reversedCheckTransaction());
  let counts;
  try {
    const moved = await report(send, archiveTransaction({ file: archiveFile(), verifier, rollback: false }));
    if (moved.stayed.length) say(`  extensions left with the earlier content: ${moved.stayed.join(', ')}`);
    counts = moved.counts;
  } catch (err) {
    const moved = await movedAfter(send, err);
    if (moved === null) throw new Error(`${err.message}\n${UNKNOWN}`);
    if (!moved) throw new Error(`${err.message}\nThe database reads as NOT MOVED. ${STILL_RUNNING}`);
    say(`  the move did not answer as expected (${firstLine(err)}), but the database reads as MOVED; checking it.`);
    counts = before.counts;
  }
  await checkMoved(send, target, pooler, password, counts);
  say('Done: the earlier content is moved and shut, and review_app signs in.');
}

async function check(send, target, pooler) {
  if (!(await report(send, stateTransaction())).moved) throw new Error('nothing has been moved, so there is nothing to check');
  if (!existsSync(join(PRIVATE, 'database-password'))) throw new Error('no database password here, so the sign-in cannot be checked');
  await checkMoved(send, target, pooler, keep('database-password', () => newPassword()), null);
  say('Checked: the earlier content is moved and shut, and review_app signs in.');
}

async function reverse(send) {
  await proveTransactions(send);
  const before = await report(send, movedCheckTransaction());
  let counts;
  try {
    counts = (await report(send, reverseTransaction({ file: readFileSync(join(HERE, 'review-copy', 'reverse.sql'), 'utf8') }))).counts;
  } catch (err) {
    const moved = await movedAfter(send, err);
    if (moved === null) throw new Error(`${err.message}\n${UNKNOWN}`);
    if (moved) throw new Error(`${err.message}\nThe database reads as NOT PUT BACK. ${STILL_RUNNING}`);
    say(`  putting back did not answer as expected (${firstLine(err)}), but the database reads as PUT BACK; checking it.`);
    counts = before.counts;
  }
  let now;
  try {
    now = await report(send, reversedCheckTransaction());
  } catch (err) {
    throw new Error(`PUT BACK BUT NOT CHECKED: ${err.message}`);
  }
  if (!now.gone || now.login !== false || JSON.stringify(now.counts) !== JSON.stringify(counts)) {
    throw new Error('put back, but the check failed; look before doing anything else');
  }
  say('Done: the earlier content is back under its own names; review_app cannot sign in.');
}

function reviewAccountEmail() {
  const email = (process.env.REVIEW_ACCOUNT_EMAIL ?? '').trim();
  if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error('REVIEW_ACCOUNT_EMAIL is not an address');
  if (email) hidden.push(process.env.REVIEW_ACCOUNT_EMAIL, email);
  return email;
}

function switchCopy() {
  const on = STEP === 'switch-on';
  say(`  Pages project ${PAGES_PROJECT}: ${on ? 'set' : 'remove'} ${SWITCH}. It takes effect at the next deployment of that project.`);
  const email = reviewAccountEmail();
  if (!APPLY) return;
  if (on) {
    if (!email) throw new Error('set REVIEW_ACCOUNT_EMAIL to the review sign-in address');
    const config = readFileSync(join(PAGES_DIR, 'wrangler.toml'), 'utf8');
    const bound = config.split(/^(?=\[)/m).some((part) => part.startsWith('[[services]]')
      && /^binding\s*=\s*"REVIEW_APP"/m.test(part) && new RegExp(`^service\\s*=\\s*"${WORKER}"`, 'm').test(part));
    if (!bound) throw new Error(`frontend/wrangler.toml has no service binding REVIEW_APP to ${WORKER} yet; add and deploy that first`);
  }
  const account = accountIdFrom(readFileSync(join(BACKEND, 'wrangler.toml'), 'utf8'));
  if (on) {
    pages(account, ['put', SWITCH], email);
  } else {
    if (!pages(account, ['list']).includes(SWITCH)) { say(`Already off: ${SWITCH} is not set.`); return; }
    pages(account, ['delete', SWITCH], 'y\n');
  }
  if (pages(account, ['list']).includes(SWITCH) !== on) throw new Error(`${SWITCH} is ${on ? 'not listed after setting it' : 'still listed after removing it'}`);
  say(`Done: ${SWITCH} is ${on ? 'set' : 'removed'}. Deploy the Pages project for it to take effect.`);
}

async function secrets(target, urlTarget) {
  say(`  Hyperdrive config ${WORKER}; Worker secrets SUPABASE_SERVICE_ROLE_KEY, SESSION_SIGNING_KEY, TOTP_ENCRYPTION_KEY;`);
  say(`  GitHub secrets REVIEW_DATABASE_URL, REVIEW_PASSWORD_HASH, ${SWITCH} in ${REPO}.`);
  const email = reviewAccountEmail();
  if (!email) say(`  REVIEW_ACCOUNT_EMAIL is not set, so ${SWITCH} would not be stored.`);
  if (!APPLY) return;
  if (urlTarget && !target.pooler) throw new Error('use the session pooler address: the workflow and Hyperdrive cannot reach the direct one');
  const toml = readFileSync(join(BACKEND, 'wrangler.toml'), 'utf8');
  if (!/^\[env\.review\]\s*$/m.test(toml) || !toml.includes(`"${WORKER}"`)) {
    throw new Error(`backend/wrangler.toml has no [env.review] named ${WORKER} yet; a secret would go to the wrong Worker`);
  }
  if (!existsSync(join(PRIVATE, 'database-password'))) throw new Error('no database password here; run STEP=archive first');
  const password = keep('database-password', () => newPassword());

  const serviceKey = await serviceKeyFor(await supabase(`/v1/projects/${target.ref}/api-keys?reveal=true`), target.ref);
  hidden.push(serviceKey);

  const pooler = urlTarget ? { host: target.host, port: '5432', database: target.database, local: false } : await copyPooler(target);
  const address = appAddress(target, pooler, password);
  hidden.push(address);

  const listed = wrangler(['hyperdrive', 'list']);
  if (!listed.includes('Listing Hyperdrive configs')) throw new Error('could not read the list of Hyperdrive configs');
  if (listed.split('\n').some((line) => line.split('│').map((c) => c.trim()).includes(WORKER))) {
    say(`Hyperdrive config ${WORKER}: already there, kept.`);
  } else {
    const made = wrangler(['hyperdrive', 'create', WORKER, `--connection-string=${address}`, '--origin-connection-limit=10', '--caching-disabled']);
    say(`Hyperdrive config ${WORKER}: made, id ${/\b[0-9a-f]{32}\b/.exec(made)?.[0] ?? '(see wrangler hyperdrive list)'}.`);
  }

  workerSecret('SUPABASE_SERVICE_ROLE_KEY', serviceKey);
  workerSecret('SESSION_SIGNING_KEY', newKey());
  workerSecret('TOTP_ENCRYPTION_KEY', newKey());
  gh(['secret', 'set', 'REVIEW_DATABASE_URL'], address);
  gh(['secret', 'set', 'REVIEW_PASSWORD_HASH'], appPasswordHash(keep('reviewer-password', () => newPassword(16))));

  if (email) gh(['secret', 'set', SWITCH], email);

  const onWorker = wrangler(['secret', 'list', '--env', 'review']);
  const onGithub = gh(['secret', 'list']);
  const missing = [
    ...['SUPABASE_SERVICE_ROLE_KEY', 'SESSION_SIGNING_KEY', 'TOTP_ENCRYPTION_KEY'].filter((n) => !onWorker.includes(n)),
    ...['REVIEW_DATABASE_URL', 'REVIEW_PASSWORD_HASH', SWITCH].filter((n) => !onGithub.includes(n)),
  ];
  if (missing.length) throw new Error(`not listed after storing: ${missing.join(', ')}`);
  say(`Done. The reviewer's password is in ${join(PRIVATE, 'reviewer-password')}. Revoke the Supabase access token when the set-up is finished.`);
}

async function main() {
  const denied = deniedRefs(process.env.REVIEW_DENY_PROJECT_REFS);
  const banner = APPLY ? 'APPLY' : REHEARSE ? 'REHEARSAL, rolled back at the end' : 'PLAN ONLY, nothing is changed';
  say(`${banner}: STEP=${STEP}. ${denied.length} project(s) are refused.`);
  if (STEP === 'switch-on' || STEP === 'switch-off') return switchCopy();
  if (STEP === 'archive') say('  would move schemas public and scm aside, shut them, and make login review_app with new public and scm.');
  if (STEP === 'reverse') say('  would move the earlier content back and switch review_app off.');
  if (process.env.SUPABASE_ACCESS_TOKEN) hidden.push(process.env.SUPABASE_ACCESS_TOKEN);

  const url = process.env.REVIEW_ADMIN_DATABASE_URL;
  let target;
  if (url) {
    hidden.push(url);
    target = adminTarget(url, process.env.REVIEW_PROJECT_REF, denied);
    say(`  project ${target.ref}, over the admin address given.`);
  } else {
    target = namedTarget(process.env.REVIEW_PROJECT_REF, denied);
    const project = listedProject(`[${await supabase(`/v1/projects/${target.ref}`)}]`, target.ref);
    say(`  project "${project.name}" (${project.ref}), through the Supabase Management API.`);
  }
  if (STEP === 'secrets') return secrets(target, Boolean(url));
  const send = url ? viaAddress(url) : viaApi(target.ref);
  const poolerFor = async () => (url
    ? { host: target.host, port: target.port, database: target.database, local: target.local }
    : copyPooler(target));
  if (STEP === 'check') return check(send, target, await poolerFor());
  await survey(send);
  if (REHEARSE) return rehearse(send);
  if (!APPLY) return undefined;
  if (STEP === 'reverse') return reverse(send);
  // Known before anything changes, so the login can be checked afterwards.
  return archive(send, target, await poolerFor());
}

main().catch((err) => {
  console.error(`stopped: ${scrub(err.message, hidden)}`);
  process.exitCode = 1;
});
