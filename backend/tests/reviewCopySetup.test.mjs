/* backend/scripts/review-copy-setup.mjs over the Management API, with a fake API and fake CLIs.
   The real thing against a real server: tests-pg/reviewCopyArchive.pg.test.ts. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, test } from 'vitest';
import {
  SUPABASE_API, accountIdFrom, deniedRefs, listedProject, namedTarget, poolerAddress, projectPoolerHost, queryRows, supabaseApi,
} from '../scripts/lib/review-copy-target.mjs';
import { archiveTransaction, reverseTransaction, surveyTransaction } from '../scripts/lib/review-copy-sql.mjs';

const REF = 'abcdefghijklmnopqrst';
const HOST = 'aws-0-ap-southeast-1.pooler.supabase.com';
const EMAIL = 'reviewer@example.test';
const TOKEN = `sbp_${'0123456789'.repeat(4)}`;
const ACCOUNT = /^account_id = "([0-9a-f]{32})"/m.exec(readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8'))[1];
const SERVICE_KEY = `h.${Buffer.from(JSON.stringify({ ref: REF, role: 'service_role' })).toString('base64url')}.s`;
const script = fileURLToPath(new URL('../scripts/review-copy-setup.mjs', import.meta.url));

let dir;
let log;
let fake;

/* Preloaded into the script: the Management API. It keeps each request; FAKE_* make it fail. */
const FAKE_API = `
  import fs from 'node:fs';
  const note = (seen) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(seen) + '\\n');
  const moved = () => fs.existsSync(process.env.FAKE_STATE + '.moved');
  const reply = (status, value) => new Response(JSON.stringify(value), { status });
  globalThis.fetch = async (address, init) => {
    const url = new URL(address);
    const sql = init.body ? JSON.parse(init.body).query : undefined;
    note({ words: 'api ' + init.method + ' ' + url.pathname + url.search, origin: url.origin, sql,
      token: init.headers.authorization === 'Bearer ${TOKEN}' });
    if (process.env.FAKE_BAD_TOKEN) return reply(401, { message: 'JWT could not be decoded' });
    if (url.pathname === '/v1/projects/${REF}') return reply(200, { id: '${REF}', ref: '${REF}', name: 'store review demo' });
    if (/^\\/v1\\/projects\\/[a-z]+$/.test(url.pathname)) return reply(404, { message: 'Project not found' });
    if (url.pathname.endsWith('/api-keys')) return reply(200, [{ name: 'service_role', api_key: '${SERVICE_KEY}' }]);
    if (url.pathname.endsWith('/pooler')) return reply(200, [{ database_type: 'PRIMARY', db_user: 'postgres.${REF}', db_host: '${HOST}' }]);
    const fail = (message) => reply(400, { message: 'Failed to run sql query: ERROR: ' + message + ' ' + sql });
    if (sql.includes('SELECT 1/0')) return fail('division by zero');
    const answer = (report) => reply(201, [{ report: JSON.stringify(report) }]);
    if (sql.includes('review.verifier')) {
      if (process.env.FAKE_SQL_FAILS) return fail(process.env.FAKE_SQL_FAILS);
      const lost = process.env.FAKE_LOSES;
      if (sql.endsWith('COMMIT;\\n') && lost !== 'before') fs.writeFileSync(process.env.FAKE_STATE + '.moved', '');
      if (lost) return reply(504, { message: 'upstream timed out' });
      return answer({ counts: { 'public.users': '3' }, stayed: [] });
    }
    if (sql.includes('DO $reverse$')) {
      fs.rmSync(process.env.FAKE_STATE + '.moved', { force: true });
      if (process.env.FAKE_LOSES) return reply(504, { message: 'upstream timed out' });
      return answer({ counts: { 'public.users': '3' }, stayed: [] });
    }
    if (sql.includes("'cron'")) return answer({ moved: moved(), tables: ['public 2'], extensions: ['citext (public)'], others: [], cron: false });
    if (sql.includes("'left'")) {
      if (process.env.FAKE_UNREADABLE && moved()) throw new TypeError('fetch failed');
      return answer({ moved: moved(), login: null, left: process.env.FAKE_LEAKS ? ['review_probe_x'] : [] });
    }
    if (sql.includes("'entry'")) return answer({ entry: [], there: moved(), counts: { 'public.users': '3' } });
    if (sql.includes("'gone'")) return answer({ gone: !moved(), login: false, counts: { 'public.users': '3' } });
    return reply(201, []);
  };
`;

/* One fake for wrangler and gh. */
const FAKE = `
  const fs = require('node:fs');
  const args = process.argv.slice(2);
  const words = args.join(' ');
  const state = process.env.FAKE_STATE;
  const seen = { words, account: process.env.CLOUDFLARE_ACCOUNT_ID, hasToken: 'SUPABASE_ACCESS_TOKEN' in process.env };
  seen.input = / list/.test(words) ? '' : fs.readFileSync(0, 'utf8');
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(seen) + '\\n');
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
  writeFileSync(join(dir, 'api.mjs'), FAKE_API);
  mkdirSync(join(dir, 'pages'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function go(env = {}) {
  writeFileSync(log, '');
  rmSync(join(dir, 'switch.moved'), { force: true });
  if (env.FAKE_MOVED) writeFileSync(join(dir, 'switch.moved'), '');
  const done = spawnSync(process.execPath, ['--import', pathToFileURL(join(dir, 'api.mjs')).href, script], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH, REVIEW_PROJECT_REF: REF, REVIEW_PRIVATE_DIR: join(dir, 'private'), REVIEW_PAGES_DIR: join(dir, 'pages'),
      SUPABASE_ACCESS_TOKEN: TOKEN, REVIEW_WRANGLER_CLI: fake, REVIEW_GH: fake, FAKE_LOG: log, FAKE_STATE: join(dir, 'switch'), ...env,
    },
  });
  const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { status: done.status, out: done.stdout + done.stderr, calls, sent: calls.filter((c) => c.sql) };
}

const clean = (out, extra = []) => {
  for (const secret of ['SCRAM-SHA', 'postgres://', 'postgresql://', EMAIL, SERVICE_KEY, TOKEN, ...extra]) assert.ok(!out.includes(secret), `printed ${secret.slice(0, 6)}`);
};

test('only a named project that is neither production nor staging is taken', () => {
  const denied = deniedRefs();
  for (const bad of denied) assert.throws(() => namedTarget(bad, denied), /production or staging/);
  assert.throws(() => namedTarget('', denied), /REVIEW_PROJECT_REF/);
  assert.throws(() => namedTarget('local', denied), /not a project ref/);
  assert.throws(() => listedProject('[]', REF), /does not list/);
  assert.deepEqual(listedProject(`[{"id":"${REF}","name":"demo"}]`, REF), { ref: REF, name: 'demo' });
  assert.deepEqual(queryRows('[{"a":1}]'), [{ a: 1 }]);
  assert.throws(() => queryRows('something else'), /JSON/);
  assert.equal(poolerAddress(HOST).port, '5432');
  assert.throws(() => poolerAddress('db.example.com'), /pooler host/);
  const other = [{ database_type: 'PRIMARY', db_user: `postgres.${'z'.repeat(20)}`, db_host: HOST }];
  assert.throws(() => projectPoolerHost(JSON.stringify(other), REF), /REVIEW_POOLER_HOST/);
});

test('the Cloudflare account is the top-level one, or nothing runs', () => {
  assert.equal(accountIdFrom(`name = "x"\naccount_id = "${'a'.repeat(32)}"\n[env.b]\n`), 'a'.repeat(32));
  for (const toml of ['name = "x"', `[env.b]\naccount_id = "${'a'.repeat(32)}"`, '# account_id = "' + 'a'.repeat(32) + '"']) {
    assert.throws(() => accountIdFrom(toml), /account_id/);
  }
});

test('the token goes to Supabase only, and only a database error counts as a refusal', async () => {
  assert.equal(SUPABASE_API, 'https://api.supabase.com');
  await assert.rejects(supabaseApi('', '/v1/projects'), /SUPABASE_ACCESS_TOKEN/);
  const answers = (status, body) => async (address, init) => {
    assert.equal(init.redirect, 'manual');
    return new Response(body, { status });
  };
  await assert.rejects(supabaseApi(TOKEN, '/v1/x', null, answers(400, '{"message":"ERROR: no"}')), (e) => e.refused === true);
  await assert.rejects(supabaseApi(TOKEN, '/v1/x', null, answers(504, 'upstream')), (e) => e.refused === false);
  await assert.rejects(supabaseApi(TOKEN, '/v1/x', null, async () => { throw new TypeError('fetch failed'); }), (e) => !e.refused && /no answer/.test(e.message));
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
  assert.equal(done.calls[0].words, `api GET /v1/projects/${REF}`);
  assert.ok(done.sent.length > 0);
  for (const { sql, words } of done.sent) {
    assert.match(sql, /^BEGIN READ ONLY;\n[\s\S]*;\nCOMMIT;\n$/);
    assert.equal(words, `api POST /v1/projects/${REF}/database/query`);
  }
  assert.ok(done.calls.every((c) => c.origin === SUPABASE_API && c.token));
  clean(done.out);
});

test('a rehearsal proves the transaction holds, runs the move and ends in ROLLBACK', () => {
  const done = go({ MODE: 'rehearse' });
  assert.equal(done.status, 0, done.out);
  assert.match(done.out, /Rehearsed and rolled back/);
  const moved = done.sent.filter((c) => c.sql.includes('review.verifier'));
  assert.equal(moved.length, 1);
  assert.ok(moved[0].sql.endsWith('ROLLBACK;\n'));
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

test('a wrong project, no token or a refused one stops before any SQL', () => {
  for (const env of [{}, { MODE: 'apply', CONFIRM: 'MOVE EARLIER CONTENT ASIDE' }, { MODE: 'rehearse' }]) {
    const wrong = go({ ...env, REVIEW_PROJECT_REF: 'tsrqponmlkjihgfedcba' });
    assert.equal(wrong.status, 1);
    assert.match(wrong.out, /answered 404: Project not found/);
    const none = go({ ...env, SUPABASE_ACCESS_TOKEN: '' });
    assert.match(none.out, /set SUPABASE_ACCESS_TOKEN/);
    assert.equal(none.calls.length, 0);
    const bad = go({ ...env, FAKE_BAD_TOKEN: '1' });
    assert.match(bad.out, /refused SUPABASE_ACCESS_TOKEN/);
    for (const done of [wrong, none, bad]) {
      assert.equal(done.status, 1);
      assert.equal(done.sent.length, 0);
      clean(done.out);
    }
  }
});

const APPLY_MOVE = { MODE: 'apply', CONFIRM: 'MOVE EARLIER CONTENT ASIDE', REVIEW_POOLER_HOST: '127.0.0.1:1/x' };
const APPLY_BACK = { STEP: 'reverse', MODE: 'apply', CONFIRM: 'PUT EARLIER CONTENT BACK' };

test('a lost answer to the move is read back and said plainly', () => {
  const moved = go({ ...APPLY_MOVE, FAKE_LOSES: 'after' });
  assert.match(moved.out, /reads as MOVED; checking it/);
  assert.match(moved.out, /tables counted before and after/);
  assert.match(moved.out, /review_app could not sign in/);
  assert.ok(moved.calls.some((c) => c.sql?.includes("'entry'")));

  const not = go({ ...APPLY_MOVE, FAKE_LOSES: 'before' });
  assert.match(not.out, /reads as NOT MOVED\. If the answer was only lost it may still be running/);

  const unknown = go({ ...APPLY_MOVE, FAKE_LOSES: 'after', FAKE_UNREADABLE: '1' });
  assert.match(unknown.out, /UNKNOWN whether it happened/);
  for (const done of [moved, not, unknown]) {
    assert.equal(done.status, 1);
    clean(done.out);
  }
});

test('a lost answer to putting back is read back too, and a refusal is not mistaken for it', () => {
  const back = go({ ...APPLY_BACK, FAKE_MOVED: '1', FAKE_LOSES: '1' });
  assert.equal(back.status, 0, back.out);
  assert.match(back.out, /reads as PUT BACK; checking it/);
  assert.match(back.out, /back under its own names/);
  clean(back.out);
});

test('STEP=check only reads, and refuses when nothing was moved', () => {
  const none = go({ STEP: 'check' });
  assert.match(none.out, /nothing to check/);
  const moved = go({ STEP: 'check', FAKE_MOVED: '1', REVIEW_POOLER_HOST: '127.0.0.1:1/x' });
  assert.match(moved.out, /review_app could not sign in/);
  for (const done of [none, moved]) {
    assert.equal(done.status, 1);
    assert.ok(done.sent.every((c) => c.sql.startsWith('BEGIN READ ONLY;')));
    clean(done.out);
  }
});

test('secrets takes the pooler host from the project and prints nothing secret', () => {
  mkdirSync(join(dir, 'private'), { recursive: true });
  writeFileSync(join(dir, 'private', 'database-password'), 'local-test-database-password\n');
  const env = { STEP: 'secrets', MODE: 'apply', CONFIRM: 'STORE THE REVIEW SECRETS', REVIEW_ACCOUNT_EMAIL: EMAIL };
  const done = go(env);
  assert.equal(done.status, 0, done.out);
  const stored = done.calls.find((c) => c.words.startsWith('secret set REVIEW_DATABASE_URL'));
  assert.ok(stored.input.includes(`review_app.${REF}:`) && stored.input.includes(`@${HOST}:5432/postgres`));
  assert.equal(done.calls.find((c) => c.words.startsWith('secret set STORE_REVIEW_COPY_EMAIL')).input, EMAIL);
  assert.ok(done.calls.every((c) => !c.words.includes(EMAIL)));
  assert.ok(done.calls.every((c) => !c.hasToken));
  clean(done.out, ['local-test-database-password']);

  const signedOut = go({ ...env, FAKE_BAD_TOKEN: '1' });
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
  assert.ok(done.calls.length > 0 && done.calls.every((c) => c.account === ACCOUNT && !c.hasToken));
  const put = done.calls.find((c) => c.words.startsWith('pages secret put'));
  assert.equal(put.words, 'pages secret put STORE_REVIEW_COPY_EMAIL --project-name houzs-erp');
  assert.equal(put.input, EMAIL);
  clean(done.out);

  const off = { STEP: 'switch-off', MODE: 'apply', CONFIRM: 'SWITCH THE REVIEW COPY OFF' };
  const removed = go(off);
  assert.equal(removed.status, 0, removed.out);
  assert.ok(removed.calls.every((c) => c.account === ACCOUNT));
  assert.ok(removed.calls.some((c) => c.words === 'pages secret delete STORE_REVIEW_COPY_EMAIL --project-name houzs-erp'));
  assert.match(go(off).out, /Already off/);
});
