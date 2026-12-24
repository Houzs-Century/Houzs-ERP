#!/usr/bin/env node
/* Staging proof for PR 6799 (one SLA mail per person per run), PR 6797 (quota refusal stays queued)
   and PR 6823 (an accepted mail is not delivered twice; the fake Resend models the key as its docs say).
   Runs the real services against the STAGING database inside one transaction that is always rolled back.
   No mail can leave: global fetch is replaced, and any other URL throws.
   RE-RUN: inert. Everything it writes is rolled back; a fresh connection checks that. */
import postgres from 'postgres';
import { d1Compat } from '../src/db/d1-compat';
import { drainEmailOutbox, sendEmail } from '../src/services/email';
import { runAssrAlerts, runAssrDailyDigest } from '../src/services/assrAlerts';
import { runSlaEscalation } from '../src/services/assrEscalation';

const STAGING = 'minnapsemfzjmtvnnvdd';
const PROD = 'anogrigyjbduyzclzjgn';
const CONFIRM_PHRASE = 'STAGING ONLY ROLLED BACK';
const DOMAIN = 'mailproof.invalid';
const DSN = process.env.DATABASE_URL ?? '';
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';

if (!DSN.includes(STAGING) || DSN.includes(PROD)) {
  console.error('REFUSED: this connection is not the staging project');
  process.exit(2);
}
console.log(`staging project ref ${STAGING} is in the connection: yes`);
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const connect = () => postgres(DSN, {
  ssl: 'require', prepare: false, max: 1, fetch_types: false, connect_timeout: 15,
  types: { bigint: { to: 20, from: [20], parse: Number, serialize: String } },
});

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === undefined ? '' : `  [${detail}]`}`);
};

let quota = false;
let calls = [];
const accepted = new Map();
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://api.resend.com/emails') throw new Error('blocked: no network in this proof');
  const body = JSON.parse(init.body);
  const key = new Headers(init.headers).get('Idempotency-Key');
  const had = accepted.get(key);
  const call = { to: body.to.map((t) => t.toLowerCase()), subject: body.subject, html: body.html, attachments: body.attachments?.length ?? 0, accepted: !quota, key, delivered: false };
  calls.push(call);
  if (had) {
    return had.body === init.body
      ? new Response(JSON.stringify({ id: had.id }), { status: 200 })
      : new Response(JSON.stringify({ statusCode: 409, name: 'invalid_idempotent_request', message: 'Same idempotency key used with a different payload.' }), { status: 409 });
  }
  if (quota) return new Response(JSON.stringify({ statusCode: 429, name: 'monthly_quota_exceeded', message: 'You have reached your monthly email sending quota.' }), { status: 429 });
  call.delivered = true;
  accepted.set(key, { id: `fake-${calls.length}`, body: init.body });
  return new Response(JSON.stringify({ id: `fake-${calls.length}` }), { status: 200 });
};
const take = () => { const c = calls; calls = []; return c; };

const required = async (q, schema, table) => (await q.unsafe(
  `SELECT column_name FROM information_schema.columns
    WHERE table_schema = $1 AND table_name = $2 AND is_nullable = 'NO' AND column_default IS NULL AND is_identity = 'NO'`,
  [schema, table])).map((r) => r.column_name).join(', ');

const testRows = async (q) => (await q.unsafe(
  `SELECT (SELECT count(*) FROM users WHERE email LIKE $1)::int AS users,
          (SELECT count(*) FROM assr_cases WHERE assr_no LIKE 'MAILPROOF-%')::int AS cases,
          (SELECT count(*) FROM email_outbox WHERE to_address LIKE $1)::int AS outbox,
          (SELECT count(*) FROM email_log WHERE to_addr LIKE $1)::int AS log`, [`%@${DOMAIN}`]))[0];

const snapshot = async (q) => JSON.stringify((await q.unsafe(
  `SELECT (SELECT count(*) FROM users)::int AS users, (SELECT count(*) FROM roles)::int AS roles,
          (SELECT count(*) FROM assr_cases)::int AS cases,
          (SELECT count(*) FROM assr_cases WHERE archived_at IS NULL)::int AS cases_not_archived,
          (SELECT coalesce(sum(alerts_fired), 0) FROM assr_stage_history)::int AS alert_flags,
          (SELECT count(*) FROM email_outbox)::int AS outbox,
          (SELECT count(*) FROM email_outbox WHERE status = 'pending')::int AS outbox_pending`))[0]);

const first = connect();
const before = await snapshot(first);
console.log(`staging before: ${before}`);
for (const t of ['users', 'roles', 'assr_cases', 'assr_stage_history']) console.log(`required columns ${t}: ${await required(first, 'public', t)}`);
if (!APPLY) { await first.end(); console.log('plan only, nothing written'); process.exit(0); }

const UNDO = new Error('rollback on purpose');
try {
  await first.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL lock_timeout = '5s'`);
    const files = new Map();
    const env = {
      DB: d1Compat(() => tx),
      RESEND_API_KEY: 'fake-key-no-network',
      EMAIL_FROM: 'Houzs ERP Staging <no-reply@mailproof.invalid>',
      PUBLIC_APP_URL: 'https://houzs-erp-staging.pages.dev',
      POD_BUCKET: { put: async (k, v) => { files.set(k, v); }, get: async (k) => (files.has(k) ? { text: async () => files.get(k) } : null) },
    };

    await tx.unsafe(`UPDATE assr_cases SET archived_at = to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS') WHERE archived_at IS NULL`);
    await tx.unsafe(`UPDATE email_outbox SET claimed_at = $1 WHERE status = 'pending'`, [new Date().toISOString()]);
    for (const key of ['email.enabled', 'email.generic', 'email.purchase_order', 'email.assr_alert_breach', 'email.assr_alert_approaching_breach', 'email.assr_sla_escalation', 'email.assr_daily_digest']) {
      const r = await tx.unsafe(`UPDATE app_settings SET value = '{"value":true}' WHERE key = $1 AND value IS DISTINCT FROM '{"value":true}' RETURNING key`, [key]);
      if (r.length) console.log(`switched on inside the transaction: ${key}`);
    }

    const role = async (name, permissions) => {
      const [had] = await tx.unsafe(`SELECT id, permissions FROM roles WHERE name = $1`, [name]);
      if (had) {
        console.log(`role "${name}" exists on staging, holds service_cases.manage: ${String(had.permissions).includes('"service_cases.manage"')}`);
        await tx.unsafe(`UPDATE roles SET permissions = $1 WHERE id = $2`, [permissions, had.id]);
        return had.id;
      }
      return (await tx.unsafe(`INSERT INTO roles (name, permissions, is_system, scope_to_pic) VALUES ($1, $2, 0, 0) RETURNING id`, [name, permissions]))[0].id;
    };
    const user = async (name, roleId) => (await tx.unsafe(
      `INSERT INTO users (email, name, role_id, status) VALUES ($1, $2, $3, 'active') RETURNING id`, [`${name}@${DOMAIN}`, name, roleId]))[0].id;
    const MANAGE = '["service_cases.manage"]';
    const managerRole = await role('MAILPROOF Manager', MANAGE);
    const plainRole = await role('MAILPROOF Plain', '[]');
    await user('manager1', managerRole);
    await user('manager2', managerRole);
    const assignee = await user('assignee', plainRole);
    let itAssignee = 0;
    for (const [i, name] of ['IT Admin', 'IT Admin (Agreement Approver)', 'IT Admin (with approval)'].entries()) {
      itAssignee = await user(`itadmin${i + 1}`, await role(name, MANAGE));
    }

    const seed = async (n, assignedTo, days, fired) => {
      const [c] = await tx.unsafe(
        `INSERT INTO assr_cases (assr_no, doc_no, stage, assigned_to, deadline_at)
         VALUES ($1, $2, 'pending_review', $3, to_char((now() - interval '3 days') at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS')) RETURNING id`,
        [`MAILPROOF-${n}`, `MAILPROOF-SO-${n}`, assignedTo]);
      await tx.unsafe(`DELETE FROM assr_stage_history WHERE assr_id = $1`, [c.id]);
      await tx.unsafe(
        `INSERT INTO assr_stage_history (assr_id, stage, entered_at, target_days, alerts_fired)
         VALUES ($1, 'pending_review', to_char((now() - ($2 || ' hours')::interval) at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'), 1, $3)`,
        [c.id, String(days * 24), fired]);
    };
    for (const n of [1, 2, 3, 4]) await seed(n, null, 3, 6);
    for (const n of [5, 6, 7]) await seed(n, assignee, 3, 6);
    await seed(8, itAssignee, 3, 6);
    await seed(9, null, 0.9, 2);

    const realManagers = new Set((await tx.unsafe(
      `SELECT lower(u.email) AS e FROM users u JOIN roles r ON r.id = u.role_id
        WHERE r.permissions LIKE '%"service_cases.manage"%' AND r.name NOT ILIKE 'IT Admin%' AND u.email NOT LIKE $1`, [`%@${DOMAIN}`])).map((r) => r.e));
    const itAdmins = new Set((await tx.unsafe(
      `SELECT lower(u.email) AS e FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name ILIKE 'IT Admin%'`)).map((r) => r.e));

    const show = (label, sent) => {
      console.log(`--- ${label}: ${sent.length} mails, ${new Set(sent.flatMap((m) => m.to)).size} people`);
      for (const m of sent.filter((x) => x.to[0].endsWith(DOMAIN))) {
        console.log(`   ${m.to[0]}  "${m.subject}"  cases listed: ${new Set(m.html.match(/MAILPROOF-\d+/g) ?? []).size}`);
      }
      console.log(`   real staging managers (names hidden): ${sent.filter((x) => realManagers.has(x.to[0])).length} mails`);
    };
    const perPersonType = (sent) => {
      const n = new Map();
      for (const m of sent) { const k = `${m.to[0]}|${m.subject.replace(/MAILPROOF-\d+/, '').replace(/\(\d+ cases\)/, '')}`; n.set(k, (n.get(k) ?? 0) + 1); }
      return Math.max(0, ...n.values());
    };

    const counts = await runAssrAlerts(env);
    const alerts = take();
    console.log(`runAssrAlerts returned ${JSON.stringify(counts)}`);
    show('SLA alert run', alerts);
    check('alert run: at most 1 mail per person per mail type', perPersonType(alerts) === 1, `max ${perPersonType(alerts)}`);
    const of = (list, who, word) => list.filter((m) => m.to[0] === `${who}@${DOMAIN}` && m.subject.includes(word));
    check('manager1 has 1 breach mail listing 4 cases', of(alerts, 'manager1', 'SLA breach').length === 1 && of(alerts, 'manager1', 'SLA breach')[0].subject.includes('(4 cases)'));
    check('assignee has 1 breach mail listing 3 cases', of(alerts, 'assignee', '').length === 1 && of(alerts, 'assignee', '')[0].subject.includes('(3 cases)'));
    check('IT Admin role holders not assigned a case: 0 mails', alerts.filter((m) => itAdmins.has(m.to[0]) && m.to[0] !== `itadmin3@${DOMAIN}`).length === 0, `${itAdmins.size} holders checked`);
    check('IT Admin user who owns a case gets that case only', of(alerts, 'itadmin3', '').length === 1 && of(alerts, 'itadmin3', 'MAILPROOF-8').length === 1);
    await runAssrAlerts(env);
    check('second run right after sends nothing', take().length === 0);

    const esc = await runSlaEscalation(env);
    const escalations = take();
    console.log(`runSlaEscalation returned ${JSON.stringify(esc)}`);
    show('Escalation run', escalations);
    check('escalation run: exactly 1 mail per person', new Set(escalations.map((m) => m.to[0])).size === escalations.length);
    check('escalation: IT Admin role holders not assigned a case: 0 mails', escalations.filter((m) => itAdmins.has(m.to[0]) && m.to[0] !== `itadmin3@${DOMAIN}`).length === 0);

    await runAssrDailyDigest(env);
    const digest = take();
    show('Daily digest', digest);
    check('digest: exactly 1 mail per person', digest.length > 0 && new Set(digest.map((m) => m.to[0])).size === digest.length);
    check('digest: 0 mails to IT Admin role holders', digest.filter((m) => itAdmins.has(m.to[0])).length === 0);

    console.log('--- Quota refusal');
    const rows = async () => tx.unsafe(
      `SELECT to_address, status, attempts, provider_id, sent_at, left(last_error, 60) AS last_error FROM email_outbox WHERE subject LIKE 'MAILPROOF quota%' ORDER BY subject`);
    const print = async (when) => { const r = await rows(); for (const x of r) console.log(`   ${when}: ${x.to_address} status=${x.status} attempts=${x.attempts} provider_id=${x.provider_id} error=${x.last_error}`); return r; };
    quota = true;
    const plain = await sendEmail(env, { to: `quota1@${DOMAIN}`, subject: 'MAILPROOF quota 1', html: '<p>plain</p>', purpose: 'generic' });
    const pdf = await sendEmail(env, { to: `quota2@${DOMAIN}`, subject: 'MAILPROOF quota 2', html: '<p>pdf</p>', purpose: 'generic', attachments: [{ filename: 'test.pdf', content: 'JVBERi0=' }] });
    check('send during quota block reports error and retrying', plain.status === 'error' && plain.retrying === true && pdf.status === 'error' && pdf.retrying === true);
    take();
    check('both mails stay pending', (await print('after refusal')).every((r) => r.status === 'pending'));
    for (let i = 1; i <= 4; i += 1) {
      const d = await drainEmailOutbox(env);
      check(`drain ${i} still refused: 1 provider call, 0 sent, 0 failed`, take().length === 1 && d.sent === 0 && d.failed === 0);
    }
    check('still pending after 4 refused drains, no attempt used up', (await print('after 4 drains')).every((r) => r.status === 'pending' && r.attempts === 1));
    quota = false;
    const back = await drainEmailOutbox(env);
    const delivered = take();
    check('quota back: next drain sends both', back.sent === 2 && delivered.length === 2 && delivered.every((m) => m.accepted), JSON.stringify(back));
    check('the PDF went with its mail', delivered.find((m) => m.to[0].startsWith('quota2'))?.attachments === 1);
    check('both rows are sent with a provider id', (await print('after quota is back')).every((r) => r.status === 'sent' && r.provider_id && r.sent_at));
    await drainEmailOutbox(env);
    check('one more drain sends no second copy', take().length === 0);

    console.log('--- Accepted mail whose row stayed pending (PR 6823)');
    const sentFirst = await sendEmail(env, { to: `twice1@${DOMAIN}`, subject: 'MAILPROOF quota twice 1', html: '<p>one</p>', purpose: 'generic' });
    const changed = await sendEmail(env, { to: `twice2@${DOMAIN}`, subject: 'MAILPROOF quota twice 2', html: '<p>two</p>', purpose: 'generic' });
    const firstPosts = take();
    check('first send: each post carries its outbox row id as the key', firstPosts.length === 2 && firstPosts[0].key === sentFirst.outboxId && firstPosts[1].key === changed.outboxId);
    await tx.unsafe(`UPDATE email_outbox SET status = 'pending', provider_id = NULL, sent_at = NULL, claimed_at = NULL, attempts = 0 WHERE id IN ($1, $2)`, [sentFirst.outboxId, changed.outboxId]);
    await tx.unsafe(`UPDATE email_outbox SET body_html = '<p>changed</p>' WHERE id = $1`, [changed.outboxId]);
    const again = await drainEmailOutbox(env);
    const retries = take();
    check('drain retries both with the same keys', retries.length === 2 && new Set(retries.map((r) => r.key)).size === 2 && retries.every((r) => [sentFirst.outboxId, changed.outboxId].includes(r.key)), JSON.stringify(again));
    check('neither mail is delivered a second time', retries.every((r) => !r.delivered));
    check('both rows end sent, same body (200) and changed body (409)', (await print('after retry')).filter((r) => r.to_address.startsWith('twice')).every((r) => r.status === 'sent'));

    console.log('--- Drain over rows shaped like app mail');
    const shapes = [['from', 'ops@mailproof.invalid', null], ['from-co', 'ops@mailproof.invalid', 'HOUZS'], ['co', null, '2990'], ['name', 'Ops <ops@mailproof.invalid>', 'HOUZS']];
    for (const [n, from, company] of shapes) {
      await tx.unsafe(`INSERT INTO email_outbox (id, to_address, cc_address, subject, body_html, purpose, ref_type, status, attempts, from_address, company_code, headers)
        VALUES ($1, $2, $3, $4, '<p>x</p>', 'generic', 'mail', 'pending', 0, $5, $6, '{"In-Reply-To":"<a@b>"}')`,
        [`mailproof-${n}`, `shape-${n}@${DOMAIN}`, `cc-${n}@${DOMAIN}`, `MAILPROOF shape ${n}`, from, company]);
      try {
        const d = await drainEmailOutbox(env);
        check(`drain sends a row with from=${from ? (from.includes('<') ? 'named' : 'bare') : 'none'} company=${company}`, d.sent === 1 && take().length === 1, JSON.stringify(d));
      } catch (e) {
        check(`drain threw on shape ${n}`, false, `${e.message} | ${String(e.stack).split('\n').slice(1, 6).join(' ')}`);
        break;
      }
    }

    console.log(`test rows inside the transaction: ${JSON.stringify(await testRows(tx))}`);
    throw UNDO;
  });
} catch (e) {
  if (e !== UNDO) { failures += 1; console.error(`FAIL  run stopped: ${e.message}\n${e.stack}`); }
}
await first.end();

const fresh = connect();
const left = await testRows(fresh);
check('fresh connection: 0 test rows left on staging', Object.values(left).every((n) => n === 0), JSON.stringify(left));
const after = await snapshot(fresh);
check('fresh connection: staging counts same as before', after === before, after);
await fresh.end();
console.log(failures ? `RESULT: ${failures} FAILED` : 'RESULT: ALL PASS');
process.exit(failures ? 1 : 0);
