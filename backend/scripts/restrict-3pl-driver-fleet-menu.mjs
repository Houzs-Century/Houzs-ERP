#!/usr/bin/env node
/* Hide Fleet / Drivers / Helpers / Regions from the 3PL lorry accounts' mobile
 * menu, while keeping Last Mile Delivery (Driver) and the plate-scoped project
 * see + POD (#6154/#6155/#6156).
 *
 * WHY. Owner, one phone per lorry: an Outsource Transporter logs in only to run
 * its own last-mile deliveries; it should not see the fleet-management pages. The
 * mobile menu's Fleet/Drivers/Helpers/Regions all gate on page access
 * `scm.transportation.drivers`; Last Mile Delivery (Driver) gates on
 * `scm.transportation.last_mile`. For a TITLED account whose ROLE carries
 * role_page_access rows, the resolved page access comes from those ROLE rows
 * (resolveMemberPageAccess -> resolvePositionAccessFromRows: explicit wins, else
 * inherit parent), so lowering the role's transportation child keys to `none`
 * — except last_mile — hides the four menu items. The board READ still works:
 * its guard is scmAreaGuard("scm.transportation.drivers", { readInheritsFrom:
 * "scm.transportation.last_mile" }), and POD gates on scm.sales.delivery
 * (writeBypass) + the scm.do.dispatch capability + the delivery scope — none of
 * which is scm.transportation.drivers.
 *
 * SCOPE, tight. ONLY the role named "3PL Driver" (the role dedicated to lorry
 * accounts). The in-house drivers' role "Driver" is NEVER touched — it keeps
 * drivers=view. The script resolves the role BY NAME and refuses if the name is
 * not unique. It lowers to `none` every scm.transportation.<child> key of that
 * role that is not already `none`, except scm.transportation.last_mile which it
 * leaves at view. It only LOWERS access (view/edit -> none); it never raises one.
 *
 * NOTE (flagged to the owner, NOT handled here): only one lorry account is on
 * role "3PL Driver" today; the other two are on role "Driver". Moving them onto
 * "3PL Driver" is a separate owner decision (it changes their whole role), so
 * this script does not touch user role assignments.
 *
 * MODE=plan (default) prints the role's before/after transportation rows and
 * writes nothing. MODE=apply needs CONFIRM="I HAVE REVIEWED THE DRY-RUN",
 * writes, then verifies on a FRESH connection that the role's drivers key is now
 * `none`, its last_mile is still `view`, and that role "Driver" (in-house) still
 * has drivers=view (untouched).
 *
 * RE-RUN: inert. Keyed on `level <> 'none'`, which a successful apply makes false
 * for every lowered key, so a second run finds nothing to lower and writes
 * nothing. It never raises an access level and never touches role "Driver". */
import postgres from 'postgres';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';
const ROLE_NAME = '3PL Driver';
const KEEP = 'scm.transportation.last_mile';
const CHILD_LIKE = 'scm.transportation.%';

const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });

/** The one role named "3PL Driver"; refuse on zero or many. */
async function resolveRoleId(client) {
  const rows = await client`SELECT id, name FROM public.roles WHERE name = ${ROLE_NAME}`;
  if (rows.length !== 1) {
    throw new Error(`expected exactly ONE role named "${ROLE_NAME}", found ${rows.length} — refusing`);
  }
  return Number(rows[0].id);
}

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'}`);

  const roleId = await resolveRoleId(sql);
  note(`role "${ROLE_NAME}" = id ${roleId}`);

  const before = await sql`
    SELECT page_key, level FROM public.role_page_access
     WHERE role_id = ${roleId} AND page_key LIKE ${CHILD_LIKE}
     ORDER BY page_key`;
  note(`\n=== role ${roleId} transportation child keys (BEFORE) ===`);
  for (const r of before) note(`  ${r.page_key.padEnd(34)} ${r.level}`);

  const toLower = before.filter((r) => r.page_key !== KEEP && r.level !== 'none');
  note(`\n=== would lower to 'none' (${toLower.length}) ===`);
  for (const r of toLower) note(`  ${r.page_key.padEnd(34)} ${r.level} -> none`);
  note(`  (kept as-is: ${KEEP} = ${before.find((r) => r.page_key === KEEP)?.level ?? '(absent)'})`);

  if (!toLower.length) { note(`\nNothing to lower.`); await sql.end({ timeout: 5 }); return; }

  if (!APPLY) {
    note(`\nPLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    await sql.end({ timeout: 5 });
    return;
  }

  note(`\n=== LOWERING ${toLower.length} key(s) to 'none' ===`);
  const wrote = await sql`
    UPDATE public.role_page_access SET level = 'none'
     WHERE role_id = ${roleId}
       AND page_key LIKE ${CHILD_LIKE}
       AND page_key <> ${KEEP}
       AND level <> 'none'
    RETURNING page_key`;
  note(`  rows lowered: ${wrote.length}`);

  await sql.end({ timeout: 5 });

  // Verify on a FRESH connection — assert the SHAPE: the role's drivers key is
  // now 'none', its last_mile is still 'view', and in-house role "Driver" still
  // has drivers=view (we never touched it).
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    note(`\n=== VERIFIED ON A FRESH CONNECTION ===`);
    const after = await check`
      SELECT page_key, level FROM public.role_page_access
       WHERE role_id = ${roleId} AND page_key LIKE ${CHILD_LIKE}
       ORDER BY page_key`;
    const lvl = (k) => after.find((r) => r.page_key === k)?.level ?? '(absent)';
    note(`  ${ROLE_NAME} drivers   = ${lvl('scm.transportation.drivers')}`);
    note(`  ${ROLE_NAME} last_mile = ${lvl('scm.transportation.last_mile')}`);
    const stillView = after.filter((r) => r.page_key !== KEEP && r.level !== 'none');
    for (const r of stillView) bad(`  ${r.page_key} is still ${r.level} (expected none)`);

    const inhouse = await check`
      SELECT level FROM public.role_page_access
       WHERE role_id = (SELECT id FROM public.roles WHERE name = 'Driver')
         AND page_key = 'scm.transportation.drivers'`;
    const inhouseLvl = inhouse[0]?.level ?? '(absent)';
    note(`  in-house role "Driver" drivers = ${inhouseLvl} (must stay 'view')`);
    if (inhouseLvl !== 'view') bad(`  in-house role "Driver" drivers is ${inhouseLvl}, expected 'view' — DID WE TOUCH IT?`);
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch(async (e) => {
  bad(e.message);
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
