#!/usr/bin/env node
/* Staging proof: a digest lost at 10:00 is posted by the 10:30 run, and never twice in a day.
   Runs the real runAssrDailyDigest and readJobs against STAGING in one transaction that is always rolled back.
   No mail can leave: every fetch throws. Prints counts only.
   RE-RUN: inert. Everything it writes is rolled back; a fresh connection checks that. */
import { PgDialect } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import { d1Compat } from '../src/db/d1-compat';
import { loadAssrAtRiskCases, loadAssrManagers, runAssrDailyDigest } from '../src/services/assrAlerts';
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

let fetches = 0;
globalThis.fetch = async () => { fetches += 1; throw new Error('blocked: no network in this proof'); };
const footprint = async (q) => (await q.unsafe(
  `SELECT (SELECT count(*) FROM email_outbox)::int AS outbox, (SELECT count(*) FROM email_log)::int AS log, (SELECT count(*) FROM announcements)::int AS notices, (SELECT count(*) FROM public.job_runs)::int AS runs`))[0];

const UNDO = new Error('rollback on purpose');
const first = connect();
const before = await footprint(first);
try {
  await first.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL lock_timeout = '5s'`);
    await tx.unsafe(`DELETE FROM announcements WHERE source = 'service_case_sla_digest'`);

    const scene = async (name, body) => {
      console.log(`--- ${name}`);
      await tx.savepoint(async (sp) => {
        const db = d1Compat(() => sp);
        await body({ DB: db }, sp);
        throw UNDO;
      }).catch((e) => { if (e !== UNDO) throw e; });
    };
    const posted = async (sp) => (await sp.unsafe(`SELECT count(*)::int AS n FROM announcements WHERE source = 'service_case_sla_digest'`))[0].n;
    const swap = (env, match, stub) => ({ ...env, DB: { prepare: (sql) => (sql.includes(match) ? stub : env.DB.prepare(sql)) } });
    const broken = { bind: () => ({ run: async () => { throw new Error('lost on purpose'); } }) };
    const blindOnce = (env) => { let looks = 0; return { ...env, DB: { prepare: (sql) => (sql.includes("source = 'service_case_sla_digest' AND created_at") && looks++ === 0 ? { bind: () => ({ first: async () => null }) } : env.DB.prepare(sql)) } }; };

    await scene('two runs on one day', async (env, sp) => {
      const due = (await loadAssrManagers(env)).length;
      const cases = (await loadAssrAtRiskCases(env)).length;
      console.log(`   managers due=${due} cases at risk=${cases}`);
      check('staging has managers and cases, so this proof can fail', due >= 1 && cases >= 1);
      const r = await runAssrDailyDigest(env);
      const [row] = await sp.unsafe(`SELECT target_user_ids FROM announcements WHERE source = 'service_case_sla_digest'`);
      check('10:00 posts one notice to every due manager', await posted(sp) === 1 && r.recipients === due && JSON.parse(row.target_user_ids).length === due, due);
      await sp.unsafe(`UPDATE announcements SET title = 'another count' WHERE source = 'service_case_sla_digest'`);
      await runAssrDailyDigest(env);
      check('10:30 posts nothing, even with another case count', await posted(sp) === 1, await posted(sp));
      await runAssrDailyDigest(blindOnce(env));
      check('control: without the new look it posts twice', await posted(sp) === 2, await posted(sp));
    });

    await scene('10:00 lost', async (env, sp) => {
      await sp.unsafe(`INSERT INTO announcements (id, title, body, is_active, created_at, target_type, target_user_ids, source) VALUES ('ann-proof-old', 'old', 'old', 1, $1, 'USER_IDS', '[]', 'service_case_sla_digest')`, [new Date(Date.now() - 86400000).toISOString()]);
      const error = await runAssrDailyDigest(swap(env, 'INSERT INTO announcements', broken)).then(() => 'none', (e) => e.message);
      check('the lost run ends as failed, not OK', error === 'digest notice was not saved', error);
      check('the lost run posted nothing', await posted(sp) === 1, await posted(sp));
      await runAssrDailyDigest(env);
      check('10:30 posts it, and the notice of the day before does not block it', await posted(sp) === 2, await posted(sp));
    });

    await scene('same case count as the unread digest of yesterday', async (env, sp) => {
      const RealDate = Date;
      globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [RealDate.now() - 86400000])); } };
      try { await runAssrDailyDigest(env); } finally { globalThis.Date = RealDate; }
      await runAssrDailyDigest(env);
      check('today still gets its own digest', await posted(sp) === 2, await posted(sp));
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
check('nothing tried to use the network', fetches === 0, fetches);

const fresh = connect();
const after = await footprint(fresh);
check('fresh connection: row counts are back to what they were', JSON.stringify(after) === JSON.stringify(before), JSON.stringify(after));
await fresh.end();
console.log(failures ? `RESULT: ${failures} FAILED` : 'RESULT: ALL PASS');
process.exit(failures ? 1 : 0);
