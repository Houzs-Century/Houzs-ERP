/* backend/scripts/review-copy-setup.mjs over the signed-in CLI, with fake CLIs.
   The real thing against a real server: tests-pg/reviewCopyArchive.pg.test.ts. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, test } from 'vitest';
import {
  SUPABASE_CLI, cliTarget, deniedRefs, linkedPoolerHost, listedProject, poolerAddress, queryRows,
} from '../scripts/lib/review-copy-target.mjs';
import { archiveTransaction, reverseTransaction, surveyTransaction } from '../scripts/lib/review-copy-sql.mjs';

const REF = 'abcdefghijklmnopqrst';
const HOST = 'aws-0-ap-southeast-1.pooler.supabase.com';
const EMAIL = 'reviewer@example.test';
const SERVICE_KEY = `h.${Buffer.from(JSON.stringify({ ref: REF, role: 'service_role' })).toString('base64url')}.s`;
const script = fileURLToPath(new URL('../scripts/review-copy-setup.mjs', import.meta.url));

let dir;
let log;
let fake;

/* One fake for supabase, wrangler and gh. It keeps what each was given; FAKE_* make it fail. */
const FAKE = `
  const fs = require('node:fs');
  const args = process.argv.slice(2);
  const words = args.join(' ');
  const at = (name) => args[args.indexOf(name) + 1];
  const state = process.env.FAKE_STATE;
  const seen = { words };
  const note = () => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(seen) + '\\n');
  if (args[0] === 'projects' || args[0] === 'db' || args[0] === 'link') {
    if (process.env.FAKE_SIGNED_OUT) {
      note();
      console.error('Access token not provided. Supply an access token by running supabase login');
      process.exit(1);
    }
  }
  if (args[0] === 'db') {
    const file = at('--file');
    seen.sql = fs.readFileSync(file, 'utf8');
    seen.mode = fs.statSync(file).mode & 0o777;
    note();
    const sql = seen.sql;
    const fail = (message) => { console.error('failed to execute query: ' + message + ' ' + sql); process.exit(1); };
    if (sql.includes('SELECT 1/0')) fail('ERROR: division by zero');
    if (process.env.FAKE_SQL_FAILS && sql.includes('review.verifier')) fail('ERROR: ' + process.env.FAKE_SQL_FAILS);
    const answer = (report) => console.log(JSON.stringify([{ report: JSON.stringify(report) }]));
    if (sql.includes("'cron'")) answer({ moved: false, tables: ['public 2'], extensions: ['citext (public)'], others: [], cron: false });
    else if (sql.includes('review.verifier')) answer({ counts: { 'public.users': '3' }, stayed: [] });
    else if (sql.includes("'left'")) answer({ moved: false, login: null, left: process.env.FAKE_LEAKS ? ['review_probe_x'] : [] });
    else console.log('[]');
    process.exit(0);
  }
  if (args[0] === 'projects' && args[1] === 'list') {
    note();
    console.log(JSON.stringify([{ id: ${JSON.stringify(REF)}, ref: ${JSON.stringify(REF)}, name: 'store review demo' }]));
    process.exit(0);
  }
  if (args[0] === 'projects') { note(); console.log(JSON.stringify([{ name: 'service_role', api_key: ${JSON.stringify(SERVICE_KEY)} }])); process.exit(0); }
  if (args[0] === 'link') {
    note();
    fs.mkdirSync(at('--workdir') + '/supabase/.temp', { recursive: true });
    fs.writeFileSync(at('--workdir') + '/supabase/.temp/pooler-url', 'postgresql://postgres.' + at('--project-ref') + ':[YOUR-PASSWORD]@${HOST}:5432/postgres');
    process.exit(0);
  }
  seen.input = / list/.test(words) ? '' : fs.readFileSync(0, 'utf8');
  note();
  if (process.env.FAKE_FAILS && words.startsWith(process.env.FAKE_FAILS)) {
    console.error(words + ' ' + seen.input);
    process.exit(1);
  }
  if (words.startsWith('pages secret put')) fs.writeFileSync(state, 'on');
  else if (words.startsWith('pages secret delete')) fs.rmSync(state, { force: true });
  else if (words.startsWith('pages secret list')) console.log(fs.existsSync(state) ? '  - STORE_REVIEW_COPY_EMAIL: Value Encrypted' : '');
  else if (words === 'hyperdrive list') console.log('Listing Hyperdrive configs');
  else if (words.startsWith('secret list --env')) console.log('SUPABASE_SERVICE_ROLE_KEY SESSION_SIGNING_KEY TOTP_ENCRYPTION_KEY');
  else if (words.startsWith('secret list')) console.log('REVIEW_DATABASE_URL REVIEW_PASSWORD_HASH STORE_REVIEW_COPY_EMAIL');
`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'review-setup-'));
  log = join(dir, 'calls');
  fake = join(dir, 'fake.cjs');
  writeFileSync(fake, FAKE);
  mkdirSync(join(dir, 'pages'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function go(env = {}) {
  writeFileSync(log, '');
  const done = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH, REVIEW_PROJECT_REF: REF, REVIEW_PRIVATE_DIR: join(dir, 'private'), REVIEW_PAGES_DIR: join(dir, 'pages'),
      REVIEW_SUPABASE_CLI: fake, REVIEW_WRANGLER_CLI: fake, REVIEW_GH: fake, FAKE_LOG: log, FAKE_STATE: join(dir, 'switch'), ...env,
    },
  });
  const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { status: done.status, out: done.stdout + done.stderr, calls, sent: calls.filter((c) => c.sql) };
}

const clean = (out, extra = []) => {
  for (const secret of ['SCRAM-SHA', 'postgres://', 'postgresql://', EMAIL, SERVICE_KEY, ...extra]) assert.ok(!out.includes(secret), `printed ${secret.slice(0, 6)}`);
};

test('the CLI is pinned, and only a named project that is neither production nor staging is taken', () => {
  assert.equal(SUPABASE_CLI, 'supabase@2.122.1');
  const denied = deniedRefs();
  for (const bad of denied) assert.throws(() => cliTarget(bad, denied), /production or staging/);
  assert.throws(() => cliTarget('', denied), /REVIEW_PROJECT_REF/);
  assert.throws(() => cliTarget('local', denied), /not a project ref/);
  assert.throws(() => listedProject('[]', REF), /does not list/);
  assert.deepEqual(listedProject(`notice\n[{"id":"${REF}","name":"demo"}]`, REF), { ref: REF, name: 'demo' });
  assert.deepEqual(queryRows('{"boundary":"b","rows":[{"a":1}]}'), [{ a: 1 }]);
  assert.throws(() => queryRows('something else'), /JSON/);
  assert.equal(poolerAddress(HOST).port, '5432');
  assert.throws(() => poolerAddress('db.example.com'), /pooler host/);
  assert.throws(() => linkedPoolerHost(`postgresql://postgres.${'z'.repeat(20)}:x@${HOST}:5432/postgres`, REF), /REVIEW_POOLER_HOST/);
});

test('every file is one explicit transaction, and only a rehearsal ends in ROLLBACK', () => {
  const verifier = 'SCRAM-SHA-256$4096:YWJj$YWJj:YWJj';
  const oneTransaction = (sql, end) => {
    assert.match(sql, /^BEGIN( READ ONLY)?;\n/);
    assert.ok(sql.endsWith(`;\n${end};\n`));
    assert.doesNotMatch(sql.slice(5, -(end.length + 3)), /^(BEGIN|COMMIT|ROLLBACK)( READ ONLY)?;/m);
  };
  const file = (name) => readFileSync(new URL(`../scripts/review-copy/${name}`, import.meta.url), 'utf8');
  oneTransaction(archiveTransaction({ file: file('archive.sql'), verifier, rollback: false }), 'COMMIT');
  oneTransaction(archiveTransaction({ file: file('archive.sql'), verifier, rollback: true }), 'ROLLBACK');
  oneTransaction(reverseTransaction({ file: file('reverse.sql') }), 'COMMIT');
  assert.match(surveyTransaction(), /^BEGIN READ ONLY;\n/);
  assert.throws(() => archiveTransaction({ file: '', verifier: "x'; DROP TABLE a; --", rollback: false }), /verifier/);
});

test('plan shows the project by name first and sends only read-only transactions', () => {
  const done = go();
  assert.equal(done.status, 0, done.out);
  assert.match(done.out, /project "store review demo" \(abcdefghijklmnopqrst\)/);
  assert.ok(done.calls[0].words.startsWith('projects list'));
  assert.ok(done.sent.length > 0);
  for (const { sql, mode, words } of done.sent) {
    assert.match(sql, /^BEGIN READ ONLY;\n[\s\S]*;\nCOMMIT;\n$/);
    assert.equal(mode, 0o600);
    assert.match(words, new RegExp(`^db query --linked --project-ref ${REF} --file \\S+ -o json --agent no$`));
  }
  clean(done.out);
});

test('a rehearsal proves the transaction holds, runs the move and ends in ROLLBACK', () => {
  const done = go({ MODE: 'rehearse' });
  assert.equal(done.status, 0, done.out);
  assert.match(done.out, /Rehearsed and rolled back/);
  const moved = done.sent.filter((c) => c.sql.includes('review.verifier'));
  assert.equal(moved.length, 1);
  assert.ok(moved[0].sql.endsWith('ROLLBACK;\n'));
  assert.equal(moved[0].mode, 0o600);
  assert.ok(done.sent.every((c) => !c.words.includes('SCRAM')));
  clean(done.out);

  const leaks = go({ MODE: 'rehearse', FAKE_LEAKS: '1' });
  assert.equal(leaks.status, 1);
  assert.match(leaks.out, /does not keep a file in one transaction/);
  assert.equal(leaks.sent.filter((c) => c.sql.includes('review.verifier')).length, 0);
});

test('a failed SQL file stops the run and repeats no secret', () => {
  for (const env of [
    { MODE: 'rehearse' },
    { MODE: 'apply', CONFIRM: 'MOVE EARLIER CONTENT ASIDE' },
  ]) {
    const done = go({ ...env, FAKE_SQL_FAILS: 'view or rule on other.base reaches the earlier content' });
    assert.equal(done.status, 1);
    assert.match(done.out, /reaches the earlier content/);
    clean(done.out);
  }
  clean(go().out, [readFileSync(join(dir, 'private', 'database-password'), 'utf8').trim()]);
});

test('a wrong project or a signed-out CLI stops before any SQL', () => {
  for (const env of [{}, { MODE: 'apply', CONFIRM: 'MOVE EARLIER CONTENT ASIDE' }, { MODE: 'rehearse' }]) {
    const wrong = go({ ...env, REVIEW_PROJECT_REF: 'tsrqponmlkjihgfedcba' });
    assert.equal(wrong.status, 1);
    assert.match(wrong.out, /does not list/);
    assert.equal(wrong.sent.length, 0);
    const out = go({ ...env, FAKE_SIGNED_OUT: '1' });
    assert.equal(out.status, 1);
    assert.match(out.out, /not signed in: run `npx supabase@2\.122\.1 login`/);
    assert.equal(out.sent.length, 0);
    clean(wrong.out + out.out);
  }
});

test('secrets takes the pooler host from the CLI link and prints nothing secret', () => {
  mkdirSync(join(dir, 'private'), { recursive: true });
  writeFileSync(join(dir, 'private', 'database-password'), 'local-test-database-password\n');
  const env = { STEP: 'secrets', MODE: 'apply', CONFIRM: 'STORE THE REVIEW SECRETS', REVIEW_ACCOUNT_EMAIL: EMAIL };
  const done = go(env);
  assert.equal(done.status, 0, done.out);
  const stored = done.calls.find((c) => c.words.startsWith('secret set REVIEW_DATABASE_URL'));
  assert.ok(stored.input.includes(`review_app.${REF}:`) && stored.input.includes(`@${HOST}:5432/postgres`));
  assert.equal(done.calls.find((c) => c.words.startsWith('secret set STORE_REVIEW_COPY_EMAIL')).input, EMAIL);
  assert.ok(done.calls.every((c) => !c.words.includes(EMAIL)));
  clean(done.out, ['local-test-database-password']);

  const signedOut = go({ ...env, FAKE_SIGNED_OUT: '1' });
  assert.equal(signedOut.status, 1);
  assert.equal(signedOut.calls.filter((c) => c.words.startsWith('secret set')).length, 0);
});

test('switch-on needs the binding and its own phrase; switch-off removes the setting', () => {
  const on = { STEP: 'switch-on', MODE: 'apply', CONFIRM: 'SWITCH THE REVIEW COPY ON', REVIEW_ACCOUNT_EMAIL: EMAIL };
  writeFileSync(join(dir, 'pages', 'wrangler.toml'), 'name = "houzs-erp"\n# [[services]] binding = "REVIEW_APP"\n');
  const unbound = go(on);
  assert.equal(unbound.status, 1);
  assert.match(unbound.out, /no service binding REVIEW_APP/);
  assert.equal(unbound.calls.length, 0);
  writeFileSync(join(dir, 'pages', 'wrangler.toml'), 'name = "houzs-erp"\n\n[[services]]\nbinding = "REVIEW_APP"\nservice = "houzs-erp-review"\n');

  assert.equal(go({ ...on, CONFIRM: 'SWITCH THE REVIEW COPY OFF' }).status, 2);
  assert.equal(go({ ...on, MODE: 'plan' }).calls.length, 0);
  assert.equal(go({ ...on, REVIEW_ACCOUNT_EMAIL: '' }).status, 1);

  const failed = go({ ...on, FAKE_FAILS: 'pages secret put' });
  assert.equal(failed.status, 1);
  clean(failed.out);

  const done = go(on);
  assert.equal(done.status, 0, done.out);
  const put = done.calls.find((c) => c.words.startsWith('pages secret put'));
  assert.equal(put.words, 'pages secret put STORE_REVIEW_COPY_EMAIL --project-name houzs-erp');
  assert.equal(put.input, EMAIL);
  clean(done.out);

  const off = { STEP: 'switch-off', MODE: 'apply', CONFIRM: 'SWITCH THE REVIEW COPY OFF' };
  const removed = go(off);
  assert.equal(removed.status, 0, removed.out);
  assert.ok(removed.calls.some((c) => c.words === 'pages secret delete STORE_REVIEW_COPY_EMAIL --project-name houzs-erp'));
  assert.match(go(off).out, /Already off/);
});
