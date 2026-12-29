#!/usr/bin/env node
/* Prepares the app-store review copy's database and secrets, from the owner's Mac.
   It prints no password, key or database address.

   MODE=plan (default) says what the step would do. With an admin address it also
   reads the database, in a read-only transaction. Nothing is changed.

   STEP=archive (default)  moves the database's earlier content into its own
                           schema and shuts it (review-copy/archive.sql), and
                           makes the login review_app. Nothing is deleted.
                           CONFIRM="MOVE EARLIER CONTENT ASIDE"
   STEP=secrets            Hyperdrive config, the Worker's three secrets and two
                           GitHub secrets. CONFIRM="STORE THE REVIEW SECRETS"
   STEP=reverse            review-copy/reverse.sql: puts the earlier content back.
                           CONFIRM="PUT EARLIER CONTENT BACK"

   Settings:
     REVIEW_PROJECT_REF        the one project this run may touch (required)
     REVIEW_ADMIN_DATABASE_URL its admin (session pooler) address; asked for,
                               hidden, when unset. Never typed into a chat.
     REVIEW_DENY_PROJECT_REFS  further projects to refuse; production and staging
                               are always refused.

   Passwords this makes are kept in ~/.houzs-review (owner-only files): the
   database login's, and the reviewer's, which the store form needs.

   STEP=secrets needs `npx supabase login` first, a signed-in wrangler and gh.

   RE-RUN: archive refuses once the content has been moved. secrets keeps the two
   passwords and the Hyperdrive config, and replaces the Worker's signing keys.
   reverse refuses when there is nothing to put back. */
import postgres from 'postgres';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pgSslMode } from './lib/pg-ssl-mode.mjs';
import {
  adminTarget, appPasswordHash, deniedRefs, newKey, newPassword, scramVerifier, scrub, serviceKeyFor,
} from './lib/review-copy-target.mjs';

const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const STEP = (process.env.STEP || 'archive').toLowerCase();
const PHRASES = {
  archive: 'MOVE EARLIER CONTENT ASIDE',
  secrets: 'STORE THE REVIEW SECRETS',
  reverse: 'PUT EARLIER CONTENT BACK',
};
const phrase = PHRASES[STEP];
if (!phrase) { console.error(`STEP must be one of: ${Object.keys(PHRASES).join(', ')}`); process.exit(2); }
if (APPLY && process.env.CONFIRM !== phrase) {
  console.error(`MODE=apply STEP=${STEP} requires CONFIRM="${phrase}"`);
  process.exit(2);
}

const WORKER = 'houzs-erp-review';
const REPO = 'Houzs-Century/Houzs-ERP';
const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND = join(HERE, '..');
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

/* One line typed or pasted without being shown. */
function askHidden(question) {
  if (!process.stdin.isTTY) return '';
  process.stdout.write(question);
  const done = spawnSync('sh', ['-c', 'stty -echo; IFS= read -r line; stty echo; printf %s "$line"'], { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8' });
  process.stdout.write('\n');
  return (done.stdout ?? '').trim();
}

function run(command, args, { input, env, cwd = BACKEND } = {}) {
  // The admin address stays in this process.
  const inherited = { ...process.env, ...env };
  delete inherited.REVIEW_ADMIN_DATABASE_URL;
  const done = spawnSync(command, args, { input, cwd, env: inherited, encoding: 'utf8', timeout: 300_000, maxBuffer: 20_000_000 });
  if (done.status !== 0) {
    const words = scrub(`${done.stdout ?? ''}\n${done.stderr ?? ''}\n${done.error?.message ?? ''}`, [...hidden, input]);
    throw new Error(`${command.split('/').pop()} failed:\n${words.trim().split('\n').slice(-12).join('\n')}`);
  }
  return done.stdout ?? '';
}

/* REVIEW_WRANGLER_CLI, REVIEW_GH and REVIEW_SUPABASE_CLI put fakes here in a test. */
function wrangler(args) {
  const cli = process.env.REVIEW_WRANGLER_CLI
    || join(dirname(createRequire(import.meta.url).resolve('wrangler/package.json')), 'wrangler-dist', 'cli.js');
  return run(process.execPath, ['--require', join(HERE, 'lib', 'wrangler-argv.cjs'), cli, '__ARGS_ON_STDIN__'], {
    input: JSON.stringify(args),
    env: { WRANGLER_WRITE_LOGS: 'false', WRANGLER_SEND_METRICS: 'false', FORCE_COLOR: '0' },
  });
}
/* `secret put` reads the value from standard input, so it cannot use the preload. */
function workerSecret(name, value) {
  const cli = process.env.REVIEW_WRANGLER_CLI
    || join(dirname(createRequire(import.meta.url).resolve('wrangler/package.json')), 'wrangler-dist', 'cli.js');
  run(process.execPath, [cli, 'secret', 'put', name, '--env', 'review'], { input: value, env: { WRANGLER_WRITE_LOGS: 'false' } });
  say(`Worker secret ${name}: stored.`);
}
const gh = (args, input) => (process.env.REVIEW_GH
  ? run(process.execPath, [process.env.REVIEW_GH, ...args, '--repo', REPO], { input })
  : run('gh', [...args, '--repo', REPO], { input }));
const supabase = (args) => {
  if (process.env.REVIEW_SUPABASE_CLI) return run(process.execPath, [process.env.REVIEW_SUPABASE_CLI, ...args]);
  const cwd = mkdtempSync(join(tmpdir(), 'review-supabase-'));
  try { return run('npx', ['--yes', 'supabase@2', ...args], { cwd }); } finally { rmSync(cwd, { recursive: true, force: true }); }
};

const settings = (url) => ({ ssl: pgSslMode(url), prepare: false, max: 1, onnotice: (n) => say(`database: ${n.message}`) });

/* Exact rows per table of the earlier content, wherever it currently sits. */
async function rowCounts(db, schemas) {
  const tables = await db`
    SELECT n.nspname AS schema, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = ANY(${schemas}) AND c.relkind IN ('r', 'm') AND c.relispopulated
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
     ORDER BY 1, 2`;
  const counts = {};
  for (const t of tables) {
    const [row] = await db`SELECT count(*)::text AS n FROM ${db(t.schema)}.${db(t.name)}`;
    counts[`${t.schema.replace(/^archive_houzs_20260612_scm$/, 'scm').replace(/^archive_houzs_20260612$/, 'public')}.${t.name}`] = row.n;
  }
  return counts;
}
const ARCHIVED = ['archive_houzs_20260612', 'archive_houzs_20260612_scm'];

async function survey(db) {
  await db.begin('READ ONLY', async (tx) => {
    const [moved] = await tx`SELECT to_regnamespace('archive_houzs_20260612') IS NOT NULL AS done`;
    const tables = await tx`
      SELECT n.nspname AS schema, count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' GROUP BY 1 ORDER BY 1`;
    const extensions = await tx`SELECT extname, extnamespace::regnamespace::text AS schema FROM pg_extension ORDER BY 1`;
    const [cron] = await tx`SELECT to_regclass('cron.job') IS NOT NULL AS there`;
    say(`  earlier content already moved: ${moved.done ? 'yes' : 'no'}`);
    say(`  tables per schema: ${tables.map((t) => `${t.schema} ${t.n}`).join(', ') || 'none'}`);
    say(`  extensions: ${extensions.map((e) => `${e.extname} (${e.schema})`).join(', ')}`);
    const others = await tx`
      SELECT DISTINCT n.nspname AS schema, pg_get_userbyid(a.grantee) AS role
        FROM pg_namespace n, aclexplode(n.nspacl) a
       WHERE n.nspname IN ('public', 'scm') AND a.grantee <> 0 AND a.grantee <> n.nspowner
         AND pg_get_userbyid(a.grantee) NOT IN ('anon', 'authenticated', 'service_role', 'authenticator', 'review_app', current_user::text)
         AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = a.grantee)
       ORDER BY 1, 2`;
    say(`  other roles with their own grant, which would lose it: ${others.map((o) => `${o.role} (${o.schema})`).join(', ') || 'none'}`);
    say(`  pg_cron installed: ${cron.there ? 'yes, check its jobs before applying' : 'no'}`);
  });
}

async function archive(url, target) {
  if (!APPLY) return;
  const password = keep('database-password', () => newPassword());
  const before = postgres(url, settings(url));
  let counted;
  try {
    counted = await rowCounts(before, ['public', 'scm']);
    await before.begin(async (tx) => {
      await tx`SELECT set_config('review.verifier', ${scramVerifier(password)}, true)`;
      await tx.unsafe(readFileSync(join(HERE, 'review-copy', 'archive.sql'), 'utf8'));
    });
  } finally { await before.end(); }

  const after = postgres(url, settings(url));
  const problems = [];
  try {
    const entry = await after`
      SELECT r.role, n.nspname AS schema, has_schema_privilege(r.role, n.oid, 'USAGE') AS enters
        FROM pg_namespace n, unnest(ARRAY['anon','authenticated','service_role','authenticator','review_app']) AS r(role)
       WHERE n.nspname = ANY(${ARCHIVED})`;
    if (!entry.length) problems.push('the archived schema is not there');
    for (const e of entry) if (e.enters !== false) problems.push(`${e.role} can enter ${e.schema}`);
    const now = await rowCounts(after, ARCHIVED);
    if (JSON.stringify(now) !== JSON.stringify(counted)) problems.push('the row counts per table differ from before');
    say(`  ${Object.keys(now).length} tables counted before and after`);
  } finally { await after.end(); }

  // The login itself, with the stored password. The pooler names it "<role>.<project>".
  const own = new URL(url);
  own.username = target.pooler ? `review_app.${target.ref}` : 'review_app';
  own.password = password;
  const asApp = postgres(own.toString(), settings(own.toString()));
  try {
    const [me] = await asApp`
      SELECT current_user AS who,
             (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = current_user::regrole) AS memberships`;
    if (me.who !== 'review_app' || me.memberships !== 0) problems.push('the review_app login is not as expected');
  } finally { await asApp.end(); }
  if (problems.length) throw new Error(`moved, but the check failed: ${problems.join('; ')}. STEP=reverse undoes it.`);
  say('Done: the earlier content is moved and shut, and review_app signs in.');
}

async function reverse(url) {
  if (!APPLY) return;
  const before = postgres(url, settings(url));
  let counted;
  try {
    counted = await rowCounts(before, ARCHIVED);
    await before.begin(async (tx) => { await tx.unsafe(readFileSync(join(HERE, 'review-copy', 'reverse.sql'), 'utf8')); });
  } finally { await before.end(); }
  const after = postgres(url, settings(url));
  try {
    const now = await rowCounts(after, ['public', 'scm']);
    const [left] = await after`
      SELECT to_regnamespace('archive_houzs_20260612') IS NULL AS gone,
             (SELECT rolcanlogin FROM pg_roles WHERE rolname = 'review_app') AS login`;
    if (!left.gone || left.login !== false || JSON.stringify(now) !== JSON.stringify(counted)) throw new Error('put back, but the check failed; look before doing anything else');
  } finally { await after.end(); }
  say('Done: the earlier content is back under its own names; review_app cannot sign in.');
}

async function secrets(target) {
  say(`  Hyperdrive config ${WORKER}; Worker secrets SUPABASE_SERVICE_ROLE_KEY, SESSION_SIGNING_KEY, TOTP_ENCRYPTION_KEY;`);
  say(`  GitHub secrets REVIEW_DATABASE_URL, REVIEW_PASSWORD_HASH in ${REPO}.`);
  if (!APPLY) return;
  if (!target.pooler) throw new Error('use the session pooler address: the workflow and Hyperdrive cannot reach the direct one');
  const toml = readFileSync(join(BACKEND, 'wrangler.toml'), 'utf8');
  if (!/^\[env\.review\]\s*$/m.test(toml) || !toml.includes(`"${WORKER}"`)) {
    throw new Error(`backend/wrangler.toml has no [env.review] named ${WORKER} yet; a secret would go to the wrong Worker`);
  }
  if (!existsSync(join(PRIVATE, 'database-password'))) throw new Error('no database password here; run STEP=archive first');
  const password = keep('database-password', () => newPassword());

  const serviceKey = await serviceKeyFor(supabase(['projects', 'api-keys', '--project-ref', target.ref, '-o', 'json']), target.ref);
  hidden.push(serviceKey);

  const address = new URL('postgres://placeholder');
  address.hostname = target.host;
  address.port = '5432';
  address.pathname = `/${target.database}`;
  address.username = `review_app.${target.ref}`;
  address.password = password;
  hidden.push(address.toString());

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
  gh(['secret', 'set', 'REVIEW_DATABASE_URL'], address.toString());
  gh(['secret', 'set', 'REVIEW_PASSWORD_HASH'], appPasswordHash(keep('reviewer-password', () => newPassword(16))));

  const onWorker = wrangler(['secret', 'list', '--env', 'review']);
  const onGithub = gh(['secret', 'list']);
  const missing = [
    ...['SUPABASE_SERVICE_ROLE_KEY', 'SESSION_SIGNING_KEY', 'TOTP_ENCRYPTION_KEY'].filter((n) => !onWorker.includes(n)),
    ...['REVIEW_DATABASE_URL', 'REVIEW_PASSWORD_HASH'].filter((n) => !onGithub.includes(n)),
  ];
  if (missing.length) throw new Error(`not listed after storing: ${missing.join(', ')}`);
  say(`Done. The reviewer's password is in ${join(PRIVATE, 'reviewer-password')}. Sign out of the Supabase CLI: npx supabase logout`);
}

async function main() {
  const denied = deniedRefs(process.env.REVIEW_DENY_PROJECT_REFS);
  say(`${APPLY ? 'APPLY' : 'PLAN ONLY, nothing is changed'}: STEP=${STEP}. ${denied.length} project(s) are refused.`);
  if (STEP === 'archive') say('  would move schemas public and scm aside, shut them, and make login review_app with new public and scm.');
  if (STEP === 'reverse') say('  would move the earlier content back and switch review_app off.');

  const url = process.env.REVIEW_ADMIN_DATABASE_URL || (APPLY ? askHidden('Paste the admin database address (hidden): ') : '');
  if (!url) {
    if (APPLY) throw new Error('need REVIEW_ADMIN_DATABASE_URL');
    if (STEP === 'secrets') await secrets(null);
    say('No admin address given, so the database was not read.');
    return;
  }
  hidden.push(url);
  const target = adminTarget(url, process.env.REVIEW_PROJECT_REF, denied);
  if (STEP === 'secrets') return secrets(target);
  const db = postgres(url, settings(url));
  try { await survey(db); } finally { await db.end(); }
  if (STEP === 'archive') await archive(url, target);
  else await reverse(url);
}

main().catch((err) => {
  console.error(`stopped: ${scrub(err.message, hidden)}`);
  process.exitCode = 1;
});
