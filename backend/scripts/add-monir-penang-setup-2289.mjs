#!/usr/bin/env node
/* One-off crew fix — add Mohammad Monir to the 27/10 Penang-setup leg he rode
   but was left off, so Trip Pay credits his outstation for that day.

   SYMPTOM (owner, 2026-12-08). Monir's Trip Pay shows nothing for 27/10, yet he
   worked that day. The trip month 23 Oct–22 Nov has no record of him on 27/10 in
   ANY source — scm.trips, scm.delivery_order_crew, the hr_trip_rows snapshot,
   or public.projects.

   CAUSE. 27/10 was a FAIR setup, not a delivery run: project 2289
   "PULAU PINANG [2990s Sofa] @ Penang Waterfront Convention Centre" (company 2),
   setup leg on lorry VRH9058 departing 2026-10-27T00:00, crewed by
   ABD KHALID BIN TA ARIF (driver) + MUHAMMAD SHAHFWAN (helper) — Monir's own
   23/10 pair — with the SECOND helper slot left empty. projectLegRows pays one
   row per lorry of the phase's crew, matched BY NAME, carrying the project's
   state ("Pulau Pinang"); a name that is not on the leg earns nothing. So this
   is a missing-crew gap, not "no work".

   FIX. Add { name: "MOHAMMAD MONIR" } to that one leg's helpers (and to the
   phase's flattened top-level helpers, the way the Projects UI stores crew).
   His employee (hr_employees id 16) carries trip_names "MOHAMMAD MONIR, MUNIR",
   so nameIndex resolves the name and Trip Pay credits his Pulau Pinang
   outstation for 27/10 once Delivery Planning is re-read. His phone is sourced
   from his existing crew rows at run time (not hard-coded: this repo is public).

   SCOPE. Exactly one row, pinned by id (2289) and company (2). Writes only
   projects.setup_crew, and only when the target leg is still exactly
   [Khalid]/[Shahfwan] and does not already carry Monir — any other state is
   REFUSED so a plan written against a stale read cannot write. Touches no other
   project, no delivery order, no pay row.

   MODE=plan (default) prints the leg's crew before/after and writes nothing.
   MODE=apply needs CONFIRM="I HAVE REVIEWED THE DRY-RUN", writes one row guarded
   on its unchanged current value, then re-reads on a FRESH connection and
   asserts Monir is now on the leg.

   RE-RUN: inert. Keyed on Monir NOT being on the leg; once he is, the edit
   reports "nothing to do" and the script exits clean without writing. */
import postgres from 'postgres';
import { addHelperToLeg, crewNames, normName, parseCrew } from './lib/project-crew-add-helper.mjs';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }

const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';

// The one incident this repair touches (prod, trip month 23 Oct–22 Nov 2026).
const CO            = 2;                 // project 2289 is company 2 (2990); pinned, not from env
const PROJECT_ID    = 2289;
const LEG_PLATE     = 'VRH9058';
const LEG_AT        = '2026-10-27T00:00';
const EXPECT_DRIVERS = ['ABD KHALID BIN TA ARIF'];
const EXPECT_HELPERS = ['MUHAMMAD SHAHFWAN'];
const HELPER_NAME   = 'MOHAMMAD MONIR';

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad  = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

/** His phone as his OTHER crew rows spell it, so the added entry matches them.
 *  Read from the DB (never hard-coded — the repo is public); '' if not found. */
async function sourcePhone(client) {
  const rows = await client`
    SELECT setup_crew, dismantle_crew FROM public.projects
     WHERE company_id IN (1, 2)
       AND (setup_crew ILIKE ${'%' + HELPER_NAME + '%'} OR dismantle_crew ILIKE ${'%' + HELPER_NAME + '%'})`;
  for (const row of rows) {
    for (const o of [parseCrew(row.setup_crew), parseCrew(row.dismantle_crew)]) {
      if (!o) continue;
      const pools = [...(Array.isArray(o.lorry_crew) ? o.lorry_crew : []), o];
      for (const pool of pools) {
        for (const list of [pool?.drivers, pool?.helpers]) {
          for (const p of Array.isArray(list) ? list : []) {
            if (p && typeof p === 'object' && normName(p.name) === normName(HELPER_NAME) && String(p.phone ?? '').trim()) {
              return String(p.phone).trim();
            }
          }
        }
      }
    }
  }
  return '';
}

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'} project=${PROJECT_ID} company=${CO}`);

  const [proj] = await sql`
    SELECT id, company_id, name, state, venue, setup_start_at, setup_crew
      FROM public.projects WHERE id = ${PROJECT_ID} AND company_id = ${CO}`;
  if (!proj) { bad(`project ${PROJECT_ID} (company ${CO}) not found — refusing.`); await sql.end({ timeout: 5 }); process.exit(1); }
  note(`\nProject: ${proj.name}`);
  note(`  state=${proj.state}  venue=${proj.venue}  setup_start_at=${proj.setup_start_at}`);

  const phone = await sourcePhone(sql);
  const original = proj.setup_crew;
  const plan = addHelperToLeg(original, {
    plate: LEG_PLATE, at: LEG_AT, expectDrivers: EXPECT_DRIVERS, expectHelpers: EXPECT_HELPERS,
    helper: { name: HELPER_NAME, phone },
  });

  if (plan.status === 'done') { note(`\nNothing to do — ${plan.why}. (re-run inert)`); await sql.end({ timeout: 5 }); return; }
  if (plan.status === 'refuse') {
    bad(`Refusing: ${plan.why}`);
    bad('The leg is not the state this repair was written against — re-investigate before running.');
    await sql.end({ timeout: 5 }); process.exit(1);
  }

  note(`\n=== PLAN: ${LEG_PLATE} setup leg at ${LEG_AT} ===`);
  note(`  driver(s): ${plan.before.drivers.join(', ')}`);
  note(`  helpers before: [${plan.before.helpers.join(', ')}]`);
  note(`  helpers after:  [${plan.after.helpers.join(', ')}]   (+${HELPER_NAME}${phone ? ', phone sourced from his existing crew rows' : ', no phone found — adding name only'})`);
  note(`  top-level helpers list also updated: ${plan.topAdded ? 'yes' : 'no (already there or absent)'}`);
  note(`  effect: Trip Pay will credit ${HELPER_NAME} the Pulau Pinang (Penang) outstation for 27/10 once Delivery Planning is re-read.`);

  if (!APPLY) { note(`\nPLAN ONLY: nothing written. Re-run MODE=apply CONFIRM="${CONFIRM_PHRASE}".`); await sql.end({ timeout: 5 }); return; }

  note(`\n=== APPLYING ===`);
  const res = await sql`
    UPDATE public.projects SET setup_crew = ${plan.json}
     WHERE id = ${PROJECT_ID} AND company_id = ${CO} AND setup_crew = ${original}`;
  if (res.count !== 1) { bad(`UPDATE touched ${res.count} rows, expected 1 (the crew changed under us?) — not verifying.`); await sql.end({ timeout: 5 }); process.exit(1); }
  note(`  wrote 1 row.`);
  await sql.end({ timeout: 5 });

  // Verify on a FRESH connection, by shape: parse the stored crew back and
  // assert Monir is on the pinned leg's helpers now.
  const verify = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    note(`\n=== VERIFIED ON A FRESH CONNECTION ===`);
    const [row] = await verify`SELECT setup_crew FROM public.projects WHERE id = ${PROJECT_ID} AND company_id = ${CO}`;
    const after = parseCrew(row?.setup_crew ?? null);
    const leg = (after?.lorry_crew ?? []).find((l) => String(l.plate ?? '').trim() === LEG_PLATE && String(l.at ?? '').trim() === LEG_AT);
    const names = crewNames(leg?.helpers);
    const present = names.some((n) => normName(n) === normName(HELPER_NAME));
    if (!present) { bad(`VERIFY: ${HELPER_NAME} is NOT on the ${LEG_PLATE} ${LEG_AT} leg after write — helpers are ${JSON.stringify(names)}`); process.exitCode = 1; }
    else note(`  ${LEG_PLATE} ${LEG_AT} helpers are now ${JSON.stringify(names)} — ${HELPER_NAME} is on the leg. Re-read Delivery Planning to pull it into Trip Pay.`);
  } finally {
    await verify.end({ timeout: 5 });
  }
}

main().catch(async (e) => {
  bad(String(e?.stack || e));
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
