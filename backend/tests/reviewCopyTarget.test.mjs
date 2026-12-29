import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'vitest';
import { verifyPassword } from '../src/services/auth';
import {
  adminTarget, appPasswordHash, deniedRefs, scramVerifier, scrub, serviceKeyFor,
} from '../scripts/lib/review-copy-target.mjs';

const REVIEW = 'abcdefghijklmnopqrst';
const denied = deniedRefs();
const pooler = (ref) => `postgres://postgres.${ref}:pw@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres`;

test('production and staging are on the deny list, read from the repo', () => {
  assert.equal(denied.length, 2);
  assert.throws(() => deniedRefs('', () => 'nothing here'), /refusing/);
  assert.ok(deniedRefs(` ${REVIEW} `).includes(REVIEW));
});

test('only the named project is accepted, and never a denied one', () => {
  assert.equal(adminTarget(pooler(REVIEW), REVIEW, denied).pooler, true);
  assert.equal(adminTarget(`postgres://postgres:pw@db.${REVIEW}.supabase.co/postgres`, REVIEW, denied).pooler, false);
  for (const bad of denied) {
    assert.throws(() => adminTarget(pooler(bad), bad, denied), /production or staging/);
    assert.throws(() => adminTarget(pooler(bad), REVIEW, denied), /production or staging/);
    assert.throws(() => adminTarget(`${pooler(REVIEW)}?sslmode=require&x=${bad}`, REVIEW, denied), /production or staging/);
  }
  assert.throws(() => adminTarget(pooler(REVIEW), '', denied), /REVIEW_PROJECT_REF/);
  assert.throws(() => adminTarget(pooler('tsrqponmlkjihgfedcba'), REVIEW, denied), /does not belong/);
  assert.throws(() => adminTarget(`${pooler(REVIEW)}?host=elsewhere`, REVIEW, denied), /no option/);
  assert.throws(() => adminTarget(pooler(REVIEW), 'local', denied), /this machine only/);
  assert.equal(adminTarget('postgres://u@127.0.0.1:1/x', 'local', denied).local, true);
});

test('a refusal never repeats the address', () => {
  try {
    adminTarget('postgres://someone:hunter2@example.invalid/x', REVIEW, denied);
    assert.fail('accepted');
  } catch (error) {
    assert.doesNotMatch(error.message, /hunter2|example\.invalid|someone/);
  }
});

test('the reviewer hash is one the app accepts', async () => {
  assert.equal(await verifyPassword('not a real password', appPasswordHash('not a real password')), true);
  assert.equal(await verifyPassword('something else', appPasswordHash('not a real password')), false);
});

test('a service key of another project is refused', async () => {
  const key = (ref, role = 'service_role') => `h.${Buffer.from(JSON.stringify({ ref, role })).toString('base64url')}.s`;
  const listed = (api_key) => JSON.stringify([{ name: 'anon', api_key: 'x' }, { name: 'service_role', api_key }]);
  assert.equal(await serviceKeyFor(listed(key(REVIEW)), REVIEW), key(REVIEW));
  await assert.rejects(serviceKeyFor(listed(key(denied[0])), REVIEW), /not the service key/);
  await assert.rejects(serviceKeyFor(listed(key(REVIEW, 'anon')), REVIEW), /not the service key/);
  await assert.rejects(serviceKeyFor('[]', REVIEW), /did not list/);
});

test('a newer-style key is accepted only when the named project takes it and refuses a made-up one', async () => {
  const secret = `sb_secret_${'a'.repeat(24)}`;
  const listed = JSON.stringify([{ name: 'default', api_key: secret }]);
  const asked = [];
  const project = (mine, other) => async (address, init) => {
    asked.push(address);
    return { status: init.headers.apikey === secret ? mine : other };
  };
  assert.equal(await serviceKeyFor(listed, REVIEW, project(200, 401)), secret);
  assert.deepEqual([...new Set(asked)], [`https://${REVIEW}.supabase.co/rest/v1/`]);
  for (const [mine, other] of [[401, 401], [200, 200], [503, 401], [302, 401]]) {
    await assert.rejects(serviceKeyFor(listed, REVIEW, project(mine, other)), /cannot prove/);
  }
  await assert.rejects(serviceKeyFor(listed, REVIEW, async () => { throw new Error(secret); }), (e) => !e.message.includes(secret));
  const masked = JSON.stringify([{ name: 'default', api_key: 'sb_secret_abc\u00b7\u00b7\u00b7' }]);
  await assert.rejects(serviceKeyFor(masked, REVIEW, project(200, 401)), /masked/);
});

test('STEP=secrets prints no password, key or address, when it works and when a tool fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-secrets-'));
  const password = 'local-test-database-password';
  const serviceKey = `h.${Buffer.from(JSON.stringify({ ref: REVIEW, role: 'service_role' })).toString('base64url')}.s`;
  const log = join(dir, 'calls');
  /* One fake for wrangler and gh. It records what it was given, and on the failing call echoes all of it. */
  const fake = join(dir, 'fake.cjs');
  writeFileSync(join(dir, 'database-password'), `${password}\n`);
  writeFileSync(fake, `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const words = args.join(' ');
    const input = / list/.test(words) ? '' : fs.readFileSync(0, 'utf8');
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ words, input }) + '\\n');
    if (process.env.FAKE_FAILS && words.startsWith(process.env.FAKE_FAILS)) {
      console.log(words + ' ' + input);
      console.error(words + ' ' + input);
      process.exit(1);
    }
    if (words === 'hyperdrive list') console.log('Listing Hyperdrive configs');
    else if (words.startsWith('secret list --env')) console.log('SUPABASE_SERVICE_ROLE_KEY SESSION_SIGNING_KEY TOTP_ENCRYPTION_KEY');
    else if (words.startsWith('secret list')) console.log('REVIEW_DATABASE_URL REVIEW_PASSWORD_HASH' + (process.env.FAKE_NO_EMAIL ? '' : ' STORE_REVIEW_COPY_EMAIL'));
  `);
  /* The key list, the one thing this step asks Supabase for over the admin address route. */
  const api = join(dir, 'api.mjs');
  writeFileSync(api, `
    globalThis.fetch = async () => (process.env.FAKE_FAILS === 'api-keys'
      ? new Response('{"message":"no"}', { status: 500 })
      : new Response(JSON.stringify([{ name: 'service_role', api_key: ${JSON.stringify(serviceKey)} }])));
  `);
  const script = fileURLToPath(new URL('../scripts/review-copy-setup.mjs', import.meta.url));
  const address = 'reviewer@example.test';
  const go = (fails, email = address) => spawnSync(process.execPath, ['--import', pathToFileURL(api).href, script], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH, MODE: 'apply', STEP: 'secrets', CONFIRM: 'STORE THE REVIEW SECRETS',
      REVIEW_PROJECT_REF: REVIEW, REVIEW_ACCOUNT_EMAIL: email, FAKE_NO_EMAIL: email ? '' : '1', REVIEW_ADMIN_DATABASE_URL: pooler(REVIEW).replace(':pw@', ':admin-test-password@'),
      REVIEW_PRIVATE_DIR: dir, REVIEW_WRANGLER_CLI: fake, REVIEW_GH: fake, SUPABASE_ACCESS_TOKEN: 'sbp_local-test-token', FAKE_FAILS: fails,
    },
  });
  try {
    for (const fails of ['', 'api-keys', 'hyperdrive create', 'secret put SESSION_SIGNING_KEY', 'secret put SUPABASE', 'secret set REVIEW_DATABASE_URL', 'secret set REVIEW_PASSWORD_HASH', 'secret set STORE_REVIEW_COPY_EMAIL']) {
      writeFileSync(log, '');
      const done = go(fails);
      const printed = done.stdout + done.stderr;
      assert.equal(done.status, fails ? 1 : 0, printed);
      const inputs = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line).input).filter((v) => v.length > 20);
      const reviewer = existsSync(join(dir, 'reviewer-password')) ? readFileSync(join(dir, 'reviewer-password'), 'utf8').trim() : null;
      for (const secret of ['sbp_local-test-token', address, password, 'admin-test-password', 'postgres://', reviewer, ...inputs, ...(fails === 'api-keys' ? [] : [serviceKey])]) {
        if (secret) assert.ok(!printed.includes(secret), `${fails || 'success'} printed a secret`);
      }
    }
    const unset = go('', '');
    assert.equal(unset.status, 1);
    assert.match(unset.stderr, /not listed after storing: STORE_REVIEW_COPY_EMAIL/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test('another program cannot echo an address or verifier through us', () => {
  const out = scrub(`failed postgres://a:b@c/d ${scramVerifier('p')} hidden-value`, ['hidden-value']);
  assert.doesNotMatch(out, /postgres:|SCRAM|hidden-value/);
});
