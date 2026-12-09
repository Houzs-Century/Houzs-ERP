#!/usr/bin/env node
/* Create one Showroom project: an ongoing project with no end date that Project
   Overview shows month by month (owner 2026-12-09).

   WHAT IT COUNTS. A Showroom project's orders are read, never re-linked: the
   orders linked to it, plus every order of its company linked to no project
   that was sold at its venue (case and outer spaces ignored) on or after its
   start date (backend/src/scm/lib/showroom-project.ts). So creating the project
   changes no order: the plan prints, month by month, the orders the rule will
   count, and the orders at the venue that stay with the project they are
   linked to.

   INPUTS (all required; the runner's env box, KEY=VALUE separated by ;):
     COMPANY_ID  the company the showroom belongs to
     VENUE       the venue exactly as the orders carry it
     START       YYYY-MM-DD, the first day it counts
     NAME        the project name people see
     BRAND       the brand, as on the company's other projects
     STATE       the state, as on the company's other projects

   MODE=plan (default) reads and prints; it writes nothing. MODE=apply needs
   CONFIRM="CREATE THE SHOWROOM PROJECT", inserts the project, its
   project_finance row and its "created" activity row in one transaction, then
   re-reads on a fresh connection: the project's type, company, venue and dates,
   its one finance row, and that the Venture Portal's Sales Attending body
   leaves it out.

   Refuses when the Showroom project type is missing (its migration has not
   reached the database), or when the company already has a live Showroom
   project at the venue.

   RE-RUN: inert. A second run finds the live Showroom project at the venue and
   creates nothing. */
import './lib/public-log-guard.mjs';
import postgres from 'postgres';

const CONFIRM_PHRASE = 'CREATE THE SHOWROOM PROJECT';
const SHOWROOM_SLUG = 'showroom';

const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

const DSN = process.env.DATABASE_URL;
if (!DSN) { bad('need DATABASE_URL'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const input = (key) => String(process.env[key] ?? '').trim();
const COMPANY_ID = Number(input('COMPANY_ID'));
const VENUE = input('VENUE');
const START = input('START');
const NAME = input('NAME');
const BRAND = input('BRAND');
const STATE = input('STATE');
const missing = [
  !Number.isInteger(COMPANY_ID) || COMPANY_ID <= 0 ? 'COMPANY_ID (a company id)' : null,
  VENUE ? null : 'VENUE',
  /^\d{4}-\d{2}-\d{2}$/.test(START) && !Number.isNaN(Date.parse(`${START}T00:00:00Z`)) ? null : 'START (YYYY-MM-DD)',
  NAME ? null : 'NAME',
  BRAND ? null : 'BRAND',
  STATE ? null : 'STATE',
].filter(Boolean);
if (missing.length) { bad(`missing or invalid: ${missing.join(', ')}`); process.exit(2); }

/* The code reads like the ones Projects mints (services/project-naming.ts),
   with SHOWROOM where a fair names its organizer. */
const slug = (s) => s.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const BASE_CODE = `${START.slice(0, 4)}-${START.slice(5, 7)}-SHOWROOM-${slug(STATE)}-${slug(VENUE)}-${slug(BRAND)}`;
const rm = (sen) => (Number(sen ?? 0) / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });

async function uniqueCode(client) {
  const rows = await client`SELECT code FROM public.projects WHERE code = ${BASE_CODE} OR code LIKE ${`${BASE_CODE}-%`}`;
  const used = new Set(rows.map((r) => r.code));
  if (!used.has(BASE_CODE)) return BASE_CODE;
  let n = 2;
  while (used.has(`${BASE_CODE}-${n}`)) n += 1;
  return `${BASE_CODE}-${n}`;
}

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'} company=${COMPANY_ID}`);
  note(`venue="${VENUE}" start=${START} name="${NAME}" brand="${BRAND}" state="${STATE}"`);

  /* A plan may run before the migration lands, to show what the project will
     count; an apply may not. */
  const [type] = await sql`SELECT id FROM public.project_event_types WHERE slug = ${SHOWROOM_SLUG}`;
  if (!type && APPLY) {
    bad('the Showroom project type does not exist yet: its migration (20261209T2300_showroom_projects.sql) has not reached this database');
    process.exitCode = 1;
    return;
  }
  note(type ? `Showroom project type: id ${type.id}` : 'Showroom project type: NOT YET IN THIS DATABASE (an apply refuses until its migration lands)');

  note(`\n=== PROJECTS OF COMPANY ${COMPANY_ID} AT THIS VENUE ===`);
  const atVenue = await sql`
    SELECT p.id, p.code, p.name, coalesce(et.slug, '-') AS type, p.start_date, p.end_date, p.status, p.archived_at
      FROM public.projects p
      LEFT JOIN public.project_event_types et ON et.id = p.event_type_id
     WHERE p.company_id = ${COMPANY_ID} AND lower(btrim(p.venue)) = lower(${VENUE})
     ORDER BY p.id`;
  if (!atVenue.length) note('  none');
  for (const p of atVenue) {
    note(`  #${p.id} ${p.code} [${p.type}] ${p.start_date ?? '-'} to ${p.end_date ?? '(open)'} ${p.status}${p.archived_at ? ' ARCHIVED' : ''}`);
  }
  const live = atVenue.find((p) => p.type === SHOWROOM_SLUG && !p.archived_at && String(p.status ?? '').toLowerCase() !== 'cancelled');
  if (live) {
    note(`\nA live Showroom project already exists here (#${live.id} ${live.code}). Nothing to create.`);
    return;
  }

  const code = await uniqueCode(sql);
  note(`\n=== THE PROJECT ${APPLY ? 'BEING CREATED' : 'TO CREATE'} ===`);
  note(`  code ${code}`);
  note(`  name "${NAME}", type Showroom, company ${COMPANY_ID}, venue "${VENUE}", brand "${BRAND}", state "${STATE}"`);
  note(`  start ${START}, no end date, stage draft, status confirmed, no PIC, no organizer`);

  note(`\n=== ORDERS IT WILL COUNT (linked to no project, at this venue, from ${START}) ===`);
  const months = await sql`
    SELECT to_char(so_date, 'YYYY-MM') AS month,
           count(*) FILTER (WHERE status <> 'DRAFT')::int AS orders,
           coalesce(sum(local_total_sen) FILTER (WHERE status <> 'DRAFT'), 0)::bigint AS sen,
           count(*) FILTER (WHERE status = 'DRAFT')::int AS drafts
      FROM scm.mfg_sales_orders
     WHERE company_id = ${COMPANY_ID} AND project_id IS NULL AND status <> 'CANCELLED'
       AND lower(btrim(venue)) = lower(${VENUE}) AND so_date >= ${START}::date
     GROUP BY 1 ORDER BY 1`;
  let orders = 0, sen = 0, drafts = 0;
  for (const m of months) {
    note(`  ${m.month}: ${m.orders} orders, RM ${rm(m.sen)}${m.drafts ? ` (+${m.drafts} draft)` : ''}`);
    orders += m.orders; sen += Number(m.sen); drafts += m.drafts;
  }
  note(`  total: ${orders} orders, RM ${rm(sen)}${drafts ? ` (+${drafts} draft)` : ''}`);

  note(`\n=== ORDERS AT THIS VENUE THAT STAY WHERE THEY ARE ===`);
  const linked = await sql`
    SELECT o.project_id, p.code, p.company_id AS project_company, count(*)::int AS orders,
           coalesce(sum(o.local_total_sen), 0)::bigint AS sen, min(o.so_date)::text AS first_day, max(o.so_date)::text AS last_day
      FROM scm.mfg_sales_orders o
      LEFT JOIN public.projects p ON p.id = o.project_id
     WHERE o.company_id = ${COMPANY_ID} AND o.project_id IS NOT NULL AND o.status NOT IN ('CANCELLED', 'DRAFT')
       AND lower(btrim(o.venue)) = lower(${VENUE}) AND o.so_date >= ${START}::date
     GROUP BY 1, 2, 3 ORDER BY 1`;
  if (!linked.length) note('  none linked to another project');
  for (const l of linked) {
    note(`  linked to #${l.project_id} ${l.code ?? '(no such project)'} (company ${l.project_company ?? '-'}): ${l.orders} orders, RM ${rm(l.sen)}, ${l.first_day} to ${l.last_day}`);
  }
  const [before] = await sql`
    SELECT count(*)::int AS orders FROM scm.mfg_sales_orders
     WHERE company_id = ${COMPANY_ID} AND project_id IS NULL AND status <> 'CANCELLED'
       AND lower(btrim(venue)) = lower(${VENUE}) AND so_date < ${START}::date`;
  note(`  before ${START} (not counted): ${before.orders} orders`);

  if (!APPLY) {
    note(`\nPLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    return;
  }

  note(`\n=== CREATING ===`);
  const created = await sql.begin(async (tx) => {
    const [p] = await tx`
      INSERT INTO public.projects (code, name, stage, status, event_type_id, brand, start_date, end_date, venue, state, organizer, pic_id, created_by, company_id)
      VALUES (${code}, ${NAME}, 'draft', 'confirmed', ${type.id}, ${BRAND}, ${START}, NULL, ${VENUE}, ${STATE}, NULL, NULL, NULL, ${COMPANY_ID})
      RETURNING id, code`;
    await tx`INSERT INTO public.project_finance (project_id) VALUES (${p.id})`;
    await tx`
      INSERT INTO public.project_activity (project_id, action, from_value, to_value, note, user_id, company_id)
      VALUES (${p.id}, 'created', NULL, ${p.code}, 'Showroom project (scripts/create-showroom-project.mjs)', NULL, ${COMPANY_ID})`;
    return p;
  });
  note(`  created #${created.id} ${created.code}`);

  await sql.end({ timeout: 5 });
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    note(`\n=== VERIFIED ON A FRESH CONNECTION ===`);
    const [row] = await check`
      SELECT p.id, p.company_id, p.venue, p.start_date, p.end_date, p.status, p.archived_at, et.slug,
             (SELECT count(*)::int FROM public.project_finance f WHERE f.project_id = p.id) AS finance_rows,
             (SELECT count(*)::int FROM public.project_activity a WHERE a.project_id = p.id AND a.action = 'created') AS created_rows
        FROM public.projects p
        LEFT JOIN public.project_event_types et ON et.id = p.event_type_id
       WHERE p.id = ${created.id}`;
    const [push] = await check`
      SELECT EXISTS (
        SELECT 1 FROM jsonb_array_elements(scm.vp_build_attendance(${COMPANY_ID}) -> 'booths') b
         WHERE (b ->> 'projectId')::bigint = ${created.id}) AS sent`;
    const problems = [
      !row ? 'the project is not there' : null,
      row && row.slug !== SHOWROOM_SLUG ? `its type is "${row.slug}", not Showroom` : null,
      row && Number(row.company_id) !== COMPANY_ID ? `its company is ${row.company_id}` : null,
      row && row.venue !== VENUE ? `its venue reads "${row.venue}"` : null,
      row && row.start_date !== START ? `its start date reads "${row.start_date}"` : null,
      row && row.end_date !== null ? `it has an end date "${row.end_date}"` : null,
      row && row.status !== 'confirmed' ? `its status is "${row.status}"` : null,
      row && row.archived_at !== null ? 'it is archived' : null,
      row && row.finance_rows !== 1 ? `${row.finance_rows} project_finance rows, not 1` : null,
      row && row.created_rows !== 1 ? `${row.created_rows} "created" activity rows, not 1` : null,
      push?.sent ? 'the Venture Portal Sales Attending body lists it as a booth' : null,
    ].filter(Boolean);
    for (const p of problems) bad(`  ${p}`);
    if (problems.length) { process.exitCode = 1; return; }
    note(`  #${row.id}: Showroom, company ${row.company_id}, venue "${row.venue}", ${row.start_date} with no end date, status ${row.status}, 1 finance row, 1 activity row; not in the Venture Portal Sales Attending body`);
  } finally {
    await check.end({ timeout: 5 });
  }
}

main()
  .catch((e) => { bad(e.message); process.exitCode = 1; })
  .finally(async () => { try { await sql.end({ timeout: 5 }); } catch { /* already closed */ } });
