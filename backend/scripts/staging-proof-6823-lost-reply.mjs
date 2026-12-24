#!/usr/bin/env node
/* Staging proof for PR 6823: the provider accepts a mail, the reply is lost, the retry must not deliver twice.
   Runs the real sendEmail and drainEmailOutbox against the STAGING database in one transaction that is always rolled back.
   No mail can leave: global fetch is replaced, and any other URL throws.
   RE-RUN: inert. Everything it writes is rolled back; a fresh connection checks that. */
import postgres from 'postgres';
import { d1Compat } from '../src/db/d1-compat';
import { drainEmailOutbox, sendEmail } from '../src/services/email';

const STAGING = 'minnapsemfzjmtvnnvdd';
const PROD = 'anogrigyjbduyzclzjgn';
const CONFIRM_PHRASE = 'STAGING ONLY ROLLED BACK';
const DOMAIN = 'lostreply.invalid';
const DSN = process.env.DATABASE_URL ?? '';
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';

if (!DSN.includes(STAGING) || DSN.includes(PROD)) { console.error('REFUSED: this connection is not the staging project'); process.exit(2); }
console.log(`staging project ref ${STAGING} is in the connection: yes`);
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) { console.error(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`); process.exit(2); }
if (!APPLY) { console.log('plan only, nothing written'); process.exit(0); }

const connect = () => postgres(DSN, {
  ssl: 'require', prepare: false, max: 1, fetch_types: false, connect_timeout: 15,
  types: { bigint: { to: 20, from: [20], parse: Number, serialize: String } },
});

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === undefined ? '' : `  [${detail}]`}`);
};

let loseReply = false;
let honourKey = true;
let posts = 0;
let deliveries = 0;
const accepted = new Map();
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://api.resend.com/emails') throw new Error('blocked: no network in this proof');
  posts += 1;
  const key = honourKey ? new Headers(init.headers).get('Idempotency-Key') : null;
  const had = key && accepted.get(key);
  let response;
  if (had) {
    response = had.body === init.body
      ? new Response(JSON.stringify({ id: had.id }), { status: 200 })
      : new Response(JSON.stringify({ statusCode: 409, name: 'invalid_idempotent_request' }), { status: 409 });
  } else {
    deliveries += 1;
    const id = `fake-${deliveries}`;
    if (key) accepted.set(key, { id, body: init.body });
    response = new Response(JSON.stringify({ id }), { status: 200 });
  }
  if (loseReply) throw new TypeError('Network connection lost.');
  return response;
};

const left = async (q) => (await q.unsafe(
  `SELECT (SELECT count(*) FROM email_outbox WHERE to_address LIKE $1)::int AS outbox,
          (SELECT count(*) FROM email_log WHERE to_addr LIKE $1)::int AS log`, [`%@${DOMAIN}`]))[0];

const UNDO = new Error('rollback on purpose');
const first = connect();
try {
  await first.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL lock_timeout = '5s'`);
    const files = new Map();
    const env = {
      DB: d1Compat(() => tx),
      RESEND_API_KEY: 'fake-key-no-network',
      EMAIL_FROM: `Houzs ERP Staging <no-reply@${DOMAIN}>`,
      POD_BUCKET: { put: async (k, v) => { files.set(k, v); }, get: async (k) => (files.has(k) ? { text: async () => files.get(k) } : null) },
    };
    await tx.unsafe(`UPDATE email_outbox SET claimed_at = $1 WHERE status = 'pending'`, [new Date().toISOString()]);
    await tx.unsafe(`UPDATE app_settings SET value = '{"value":true}' WHERE key = 'email.enabled'`);

    const row = async (id) => (await tx.unsafe(`SELECT status, attempts, provider_id, claimed_at, last_error FROM email_outbox WHERE id = $1`, [id]))[0];
    const run = async (name, { extra = {}, crash = false, control = false } = {}) => {
      console.log(`--- ${name}`);
      honourKey = !control;
      posts = 0;
      deliveries = 0;
      accepted.clear();
      const noOutboxUpdate = { bind: () => ({ run: async () => ({}) }) };
      const sendEnv = crash
        ? { ...env, DB: { prepare: (sql) => (sql.startsWith('UPDATE email_outbox') ? noOutboxUpdate : env.DB.prepare(sql)) } }
        : env;
      loseReply = true;
      const r = await sendEmail(sendEnv, { to: `${name.replace(/\W+/g, '-')}@${DOMAIN}`, subject: `LOSTREPLY ${name}`, html: '<p>x</p>', purpose: 'generic', ...extra });
      loseReply = false;
      const mid = await row(r.outboxId);
      console.log(`   after lost reply: posts=${posts} deliveries=${deliveries} status=${mid.status} attempts=${mid.attempts} error=${mid.last_error}`);
      check('provider delivered once, app saw an error, row is pending', deliveries === 1 && r.status === 'error' && mid.status === 'pending');
      if (crash) {
        const held = await drainEmailOutbox(env);
        check('row still held by the dead sender is not retried yet', held.processed === 0 && posts === 1);
        await tx.unsafe(`UPDATE email_outbox SET claimed_at = $1 WHERE id = $2`, [new Date(Date.now() - 11 * 60_000).toISOString(), r.outboxId]);
      }
      const d = await drainEmailOutbox(env);
      const end = await row(r.outboxId);
      console.log(`   after retry: posts=${posts} deliveries=${deliveries} status=${end.status} attempts=${end.attempts} provider_id=${end.provider_id}`);
      check('the drain really retried it', d.processed === 1 && posts === 2);
      if (control) {
        check('control without the key: delivered twice, so this proof can fail', deliveries === 2);
      } else {
        check('delivered once in total', deliveries === 1);
        check('row ends sent with the first mail id', end.status === 'sent' && end.provider_id === 'fake-1');
      }
      await drainEmailOutbox(env);
      check('one more drain posts nothing', posts === 2);
    };

    await run('plain');
    await run('pdf', { extra: { attachments: [{ filename: 'test.pdf', content: 'JVBERi0=' }] } });
    await run('cc text headers', { extra: { cc: `cc@${DOMAIN}`, text: 'x', replyTo: `reply@${DOMAIN}`, headers: { 'In-Reply-To': '<a@b>', 'X-Test': '1' } } });
    await run('sender died', { crash: true });
    await run('control', { control: true });
    console.log(`test rows inside the transaction: ${JSON.stringify(await left(tx))}`);
    throw UNDO;
  });
} catch (e) {
  if (e !== UNDO) { failures += 1; console.error(`FAIL  run stopped: ${e.message}\n${e.stack}`); }
}
await first.end();

const fresh = connect();
const rows = await left(fresh);
check('fresh connection: 0 test rows left on staging', rows.outbox === 0 && rows.log === 0, JSON.stringify(rows));
await fresh.end();
console.log(failures ? `RESULT: ${failures} FAILED` : 'RESULT: ALL PASS');
process.exit(failures ? 1 : 0);
