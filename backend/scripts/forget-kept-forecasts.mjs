#!/usr/bin/env node
/* Forget kept forecasts (scm.acc_forecast_kept) so the half-hourly forecast-kept
   job works them out again from the books as they stand now.

   WHY. A month gone by is kept as REBUILT from the books of the months before it
   (each line's share and 3-month average), and the running month is kept as the
   forecast showed it. A later write to those earlier months - the 2026-12-22
   back-fill of deposit invoices moved income between Sep, Oct and Nov, and into
   2990's Jun-Aug - leaves the kept forecast on the old books while Actual beside
   it reads the new ones, so the Difference shows the change of books rather than
   how far the forecast was off.

   WHAT. Deletes the kept row of each COMPANIES x MONTHS pair that has one, and
   nothing else: the books, the orders and the forecast figures Finance typed are
   not touched. The job keeps one month per run (running month first, then the
   months gone by, oldest first), so N forgotten months are back after about N
   half-hours.

   COMPANIES  company ids, comma separated (e.g. 1,2) - required.
   MONTHS     YYYY-MM, comma separated (e.g. 2026-09,2026-10) - required.

   MODE=plan (default) lists the rows that would go and writes nothing.
   MODE=apply needs CONFIRM="FORGET <n> KEPT FORECASTS" with n as the plan
   counted it, deletes in one transaction, then re-reads on a FRESH connection
   and fails unless each named row is gone (or already kept again by the job,
   after this run started) and every other kept row is still there, unchanged.

   RE-RUN: inert once the rows are gone; after the job has kept them again it
   forgets them again, so run it only when the books under them changed. */
import postgres from 'postgres';

const MODE = (process.env.MODE || 'plan').toLowerCase();
const APPLY = MODE === 'apply';
const list = (name, re) => {
  const raw = (process.env[name] || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (raw.length === 0) { console.error(`${name} is required`); process.exit(1); }
  const bad = raw.filter((s) => !re.test(s));
  if (bad.length > 0) { console.error(`${name}: not understood: ${bad.join(', ')}`); process.exit(1); }
  return [...new Set(raw)];
};
const COMPANIES = list('COMPANIES', /^\d{1,9}$/).map(Number);
const MONTHS = list('MONTHS', /^\d{4}-(0[1-9]|1[0-2])$/);
const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('DATABASE_URL is not set'); process.exit(2); }
const connect = () => postgres(DSN, { ssl: DSN.includes('sslmode=disable') ? false : 'require', prepare: false, max: 1 });
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const ringgit = (sen) => (sen === null || sen === undefined ? '-' : (Number(sen) / 100).toFixed(2));

const keptRows = (sql) => sql`
  SELECT company_id::int AS company_id, month, kept_on::text AS kept_on, rebuilt, taken_at, taken_by,
         md5(figures::text || coalesce(revenue::text, '')) AS digest,
         figures->'total'->'totals'->>'netProfitSen' AS net_sen
    FROM scm.acc_forecast_kept
   WHERE company_id = ANY(${COMPANIES})
   ORDER BY company_id, month`;
const named = (r) => MONTHS.includes(r.month);

async function main() {
  const sql = connect();
  try {
    const before = await keptRows(sql);
    const going = before.filter(named);
    const staying = before.filter((r) => !named(r));
    note(`companies ${COMPANIES.join(', ')}; months ${MONTHS.join(', ')}`);
    for (const r of going) note(`  forget company ${r.company_id} ${r.month}: kept ${r.kept_on}${r.rebuilt ? ' (rebuilt)' : ''} at ${r.taken_at.toISOString()}, net profit ${ringgit(r.net_sen)}`);
    for (const c of COMPANIES) for (const m of MONTHS) if (!going.some((r) => r.company_id === c && r.month === m)) note(`  company ${c} ${m}: nothing kept, nothing to forget`);
    note(`${going.length} kept forecast(s) to forget; ${staying.length} other kept row(s) of these companies stay`);

    const phrase = `FORGET ${going.length} KEPT FORECASTS`;
    if (!APPLY) { note(`PLAN: nothing written. Re-run with MODE=apply and CONFIRM="${phrase}".`); return; }
    if (process.env.CONFIRM !== phrase) { console.error(`apply needs CONFIRM="${phrase}"`); process.exit(1); }
    if (going.length === 0) { note('APPLY: nothing to forget.'); return; }

    const [{ started }] = await sql`SELECT now() AS started`;
    await sql.begin(async (tx) => {
      for (const c of COMPANIES) {
        await tx`DELETE FROM scm.acc_forecast_kept WHERE company_id = ${c} AND month = ANY(${MONTHS})`;
      }
    });

    // Fresh connection: the read must not ride the writer's session.
    const verify = postgres(DSN, { ssl: DSN.includes('sslmode=disable') ? false : 'require', prepare: false, max: 1 });
    try {
      const after = await keptRows(verify);
      const stale = after.filter((r) => named(r) && r.taken_at <= started);
      if (stale.length > 0) throw new Error(`verify failed: still kept from before this run: ${stale.map((r) => `${r.company_id}/${r.month}`).join(', ')}`);
      const key = (r) => `${r.company_id}/${r.month}`;
      const afterOthers = new Map(after.filter((r) => !named(r)).map((r) => [key(r), r]));
      const changed = staying.filter((r) => afterOthers.get(key(r))?.digest !== r.digest);
      if (changed.length > 0) throw new Error(`verify failed: another kept row went or changed: ${changed.map(key).join(', ')}`);
      const again = after.filter((r) => named(r));
      for (const r of again) note(`  company ${r.company_id} ${r.month}: already kept again by the job at ${r.taken_at.toISOString()}`);
      note(`APPLY OK: ${going.length} forgotten; ${staying.length} other kept row(s) unchanged. The job keeps one month per half hour from now.`);
    } finally { await verify.end({ timeout: 5 }); }
  } finally { await sql.end({ timeout: 5 }); }
}
main().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
