#!/usr/bin/env node
/* Put back, as CANCELLED, the short-hour docks HR cancelled before cancelling kept the row
 * (owner 2026-12-29: what HR cancelled on 2026-12-28 stays cancelled). Those rows were
 * deleted, so Settle month would dock them again. The employee, day, hours, who and when
 * come from the audit log entry each cancel wrote (hr.hour_deductions.undo).
 *
 * Nobody's pay changes: every row goes in with cancelled_at set, which payroll leaves out.
 * RUN IT ONLY AFTER the Worker that reads cancelled_at is live; an older one docks them.
 * A day that has a dock row now is left alone and counted.
 *
 *   MODE=plan (default) counts and writes nothing.
 *   MODE=apply needs CONFIRM="KEEP THE CANCELLED DOCKS CANCELLED" and EXPECT_ROWS=<the
 *   plan's figure>, writes in one transaction, then checks on a fresh connection that each
 *   row is there, cancelled, with its hours, and that the hours docked did not move.
 *   The log is public: counts only, no person and no day.
 *
 * RE-RUN: inert. Every day it wrote has a dock row, so the next plan finds 0. */
import postgres from 'postgres';
import { planCancelledDocks } from './lib/cancelled-hour-docks.mjs';
import { pgSslMode } from './lib/pg-ssl-mode.mjs';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'KEEP THE CANCELLED DOCKS CANCELLED';
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const docked = async (client) => (await client`
  SELECT count(*)::int AS n, COALESCE(sum(hours), 0)::text AS hours FROM public.hr_hour_deductions WHERE cancelled_at IS NULL`)[0];

async function readPlan(client) {
  const events = await client`
    SELECT e.company_id::int AS company_id, e.id::int AS employee_id, a.meta::jsonb->>'work_date' AS work_date,
           a.meta::jsonb->>'hours' AS hours, a.meta::jsonb->>'source' AS source, a.actor_id AS cancelled_by,
           to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cancelled_at
      FROM public.audit_events a
      LEFT JOIN public.hr_employees e ON e.id = (a.meta::jsonb->>'employee_id')::bigint
     WHERE a.action = 'hr.hour_deductions.undo'`;
  const days = await client`SELECT employee_id::int AS e, work_date::text AS d FROM public.hr_hour_deductions`;
  return { events: events.length, ...planCancelledDocks(events, new Set(days.map((r) => `${r.e}|${r.d}`))) };
}

async function apply(client, expected) {
  return client.begin(async (tx) => {
    await tx`LOCK TABLE public.hr_hour_deductions IN SHARE ROW EXCLUSIVE MODE`;
    const { rows } = await readPlan(tx);
    if (rows.length !== expected) throw new Error(`EXPECT_ROWS=${expected}, but ${rows.length} would be written now. Nothing written; plan again.`);
    const before = await docked(tx);
    for (const r of rows) {
      await tx`
        INSERT INTO public.hr_hour_deductions (company_id, employee_id, work_date, hours, source, note, cancelled_at, cancelled_by)
        VALUES (${r.company_id}, ${r.employee_id}, ${r.work_date}, ${r.hours}, ${r.source}, 'Cancelled by HR', ${r.cancelled_at}, ${r.cancelled_by})`;
    }
    return { rows, before };
  });
}

async function verify({ rows, before }) {
  const fresh = postgres(DSN, { ssl: pgSslMode(DSN), prepare: false, max: 1 });
  try {
    const kept = await fresh`
      SELECT employee_id::int AS e, work_date::text AS d, hours::text AS hours, cancelled_at IS NOT NULL AS cancelled FROM public.hr_hour_deductions`;
    const byDay = new Map(kept.map((k) => [`${k.e}|${k.d}`, k]));
    const wrong = rows.filter((r) => {
      const k = byDay.get(`${r.employee_id}|${r.work_date}`);
      return !k || !k.cancelled || Number(k.hours) !== r.hours;
    }).length;
    const after = await docked(fresh);
    if (wrong) throw new Error(`${wrong} of ${rows.length} rows are missing, not cancelled, or have other hours.`);
    if (after.n !== before.n || after.hours !== before.hours) throw new Error(`the docked hours moved: ${before.n} rows / ${before.hours}h before, ${after.n} / ${after.hours}h after.`);
    note(`verified on a fresh connection: ${rows.length} rows cancelled; still docked ${after.n} rows / ${after.hours}h, as before`);
  } finally {
    await fresh.end({ timeout: 5 });
  }
}

const sql = postgres(DSN, { ssl: pgSslMode(DSN), prepare: false, max: 1 });
try {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'}`);
  const plan = await readPlan(sql);
  const hours = plan.rows.reduce((s, r) => s + Math.round(r.hours * 100), 0) / 100;
  note(`${plan.events} cancels in the audit log; ${plan.rows.length} to put back as cancelled (${hours}h); ${plan.taken} already have a dock row; ${plan.unreadable} cannot be read`);
  if (!APPLY) note(`PLAN ONLY. To write: MODE=apply CONFIRM="${CONFIRM_PHRASE}" EXPECT_ROWS=${plan.rows.length}`);
  else {
    const expected = Number(process.env.EXPECT_ROWS);
    if (!process.env.EXPECT_ROWS || !Number.isInteger(expected)) throw new Error('MODE=apply requires EXPECT_ROWS=<the figure from the plan>');
    await verify(await apply(sql, expected));
  }
} catch (e) {
  bad(e.message);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
