#!/usr/bin/env node
/* Staging proof: a digest run cut off part-way is finished by the next run and nobody is mailed twice.
   Runs the real runAssrDailyDigest, drainEmailOutbox and readJobs against STAGING in one transaction that is always rolled back.
   No mail can leave: global fetch is replaced, and any other URL throws. Prints counts only.
   RE-RUN: inert. Everything it writes is rolled back; a fresh connection checks that. */
import { PgDialect } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import { d1Compat } from '../src/db/d1-compat';
import { loadAssrAtRiskCases, loadAssrMailManagers, runAssrDailyDigest } from '../src/services/assrAlerts';
import { drainEmailOutbox } from '../src/services/email';
import { readJobs } from '../src/services/healthMeasures';

const STAGING = 'minnapsemfzjmtvnnvdd';
const PROD = 'anogrigyjbduyzclzjgn';
const CONFIRM_PHRASE = 'STAGING ONLY ROLLED BACK';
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

let accepted = [];
let hangAt = Infinity;
let hung = () => {};
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://api.resend.com/emails') throw new Error('blocked: no network in this proof');
  if (accepted.length + 1 === hangAt) { hung(); return new Promise(() => {}); }
  accepted.push([JSON.parse(init.body).to].flat().join(','));
  return new Response(JSON.stringify({ id: `fake-${accepted.length}` }), { status: 200 });
};
const never = () => new Promise(() => {});
const dead = { bind: () => dead, run: never, all: never, first: never };
const twice = () => accepted.length - new Set(accepted).size;
const footprint = async (q) => (await q.unsafe(
  `SELECT (SELECT count(*) FROM email_outbox)::int AS outbox, (SELECT count(*) FROM email_log)::int AS log, (SELECT count(*) FROM public.job_runs)::int AS runs`))[0];

const UNDO = new Error('rollback on purpose');
const first = connect();
const before = await footprint(first);
try {
  await first.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL lock_timeout = '5s'`);
    await tx.unsafe(`UPDATE email_outbox SET claimed_at = $1 WHERE status = 'pending'`, [new Date().toISOString()]);
    await tx.unsafe(`UPDATE app_settings SET value = '{"value":true}' WHERE key IN ('email.enabled', 'email.assr_daily_digest')`);

    const scene = async (name, body) => {
      console.log(`--- ${name}`);
      accepted = [];
      hangAt = Infinity;
      await tx.savepoint(async (sp) => {
        const db = d1Compat(() => sp);
        await body({ DB: db, RESEND_API_KEY: 'fake-key-no-network', EMAIL_FROM: 'Houzs ERP Staging <no-reply@digest.invalid>', PUBLIC_APP_URL: 'https://digest.invalid' }, sp);
        throw UNDO;
      }).catch((e) => { if (e !== UNDO) throw e; });
    };
    const killedAfter = async (env, mails) => {
      let logged = 0;
      await new Promise((resolve, reject) => {
        const DB = { prepare: (sql) => {
          if (logged === mails) { resolve(); return dead; }
          const st = env.DB.prepare(sql);
          return sql.includes('INSERT INTO email_log') ? { bind: (...v) => ({ run: async () => { const r = await st.bind(...v).run(); logged += 1; return r; } }) } : st;
        } };
        runAssrDailyDigest({ ...env, DB }).then(() => reject(new Error('the run was not cut off')), reject);
      });
    };

    let due = 0;
    await scene('cut off after two managers', async (env) => {
      due = (await loadAssrMailManagers(env)).length;
      const cases = (await loadAssrAtRiskCases(env)).length;
      console.log(`   managers due=${due} cases at risk=${cases}`);
      check('staging has at least 3 managers and 1 case, so this proof can fail', due >= 3 && cases >= 1);
      await killedAfter(env, 2);
      check('the cut-off run mailed 2', accepted.length === 2, accepted.length);
      const r = await runAssrDailyDigest(env);
      check('the next run mails exactly the rest', r.recipients === due - 2 && accepted.length === due, `${accepted.length} of ${due}`);
      check('nobody twice', twice() === 0);
      const again = await runAssrDailyDigest(env);
      check('a third run mails nobody', again.recipients === 0 && accepted.length === due);
    });

    await scene('cut off while the provider call is open', async (env, sp) => {
      hangAt = 2;
      const open = new Promise((resolve) => { hung = resolve; });
      void runAssrDailyDigest(env);
      await open;
      hangAt = Infinity;
      await runAssrDailyDigest(env);
      check('the next run leaves the open one to the outbox', accepted.length === due - 1, `${accepted.length} of ${due}`);
      await sp.unsafe(`UPDATE email_outbox SET claimed_at = $1 WHERE purpose = 'assr_daily_digest' AND status = 'pending'`, [new Date(Date.now() - 11 * 60_000).toISOString()]);
      await drainEmailOutbox(env);
      check('the outbox drain finishes it, nobody twice', accepted.length === due && twice() === 0, `${accepted.length} of ${due}`);
    });

    await scene('failed every try', async (env, sp) => {
      await runAssrDailyDigest(env);
      await sp.unsafe(`UPDATE email_outbox SET status = 'failed', attempts = 3 WHERE id = (SELECT id FROM email_outbox WHERE purpose = 'assr_daily_digest' ORDER BY created_at DESC LIMIT 1)`);
      const r = await runAssrDailyDigest(env);
      const [row] = await sp.unsafe(`SELECT count(*)::int AS n FROM email_outbox WHERE purpose = 'assr_daily_digest' AND status = 'pending' AND attempts = 0 AND created_at >= $1`, [new Date().toISOString().slice(0, 10)]);
      check('a digest that gave up is queued again on its own row', r.recipients === 0 && row.n === 1, row.n);
    });

    await scene('control: without the look at who already has it', async (env) => {
      await killedAfter(env, 2);
      const blind = { ...env, DB: { prepare: (sql) => (sql.includes('UNION') ? { bind: () => ({ all: async () => ({ results: [] }) }) } : env.DB.prepare(sql)) } };
      await runAssrDailyDigest(blind);
      check('control mails 2 people twice', twice() === 2, twice());
    });

    await scene('System Health', async (_env, sp) => {
      const run = (job, min, status) => sp.unsafe(
        `INSERT INTO public.job_runs (id, job, started_at, status, duration_ms) VALUES (gen_random_uuid(), $1, clock_timestamp() - make_interval(mins => $2::int), $3, $4)`,
        [job, min, status, status === 'ok' ? 1000 : null]);
      await run('sla', 16, 'running');
      await run('zz-young', 14, 'running');
      await run('assr-digest', 40, 'running');
      await run('assr-digest', 10, 'ok');
      const dialect = new PgDialect();
      const db = { execute: (q) => { const c = dialect.sqlToQuery(q); return sp.unsafe(c.sql, c.params); } };
      const jobs = new Map((await readJobs(db, Date.now())).map((j) => [j.job, j]));
      check('a daily run cut off 16 min ago is critical', jobs.get('sla').verdict === 'critical', jobs.get('sla').reason);
      check('a run 14 min old is still ok', jobs.get('zz-young').verdict === 'ok', jobs.get('zz-young').reason);
      check('finished by a later run: a warning, not OK', jobs.get('assr-digest').verdict === 'warning', jobs.get('assr-digest').reason);
    });
    throw UNDO;
  });
} catch (e) {
  if (e !== UNDO) { failures += 1; console.error(`FAIL  run stopped: ${e.message}`); }
}
await first.end();

const fresh = connect();
const after = await footprint(fresh);
check('fresh connection: row counts are back to what they were', JSON.stringify(after) === JSON.stringify(before), JSON.stringify(after));
await fresh.end();
console.log(failures ? `RESULT: ${failures} FAILED` : 'RESULT: ALL PASS');
process.exit(failures ? 1 : 0);
