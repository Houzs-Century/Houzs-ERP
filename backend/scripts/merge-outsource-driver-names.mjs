#!/usr/bin/env node
/* Merge the outsource lorry drivers' free-typed name variants to ONE canonical
 * spelling each, so the Last Mile driver filter lists each person once.
 *
 * WHY (owner 2026-12-02). Crewing a delivery types the driver's name as FREE
 * TEXT, so one person becomes many spellings across hundreds of records — the
 * driver dropdown on the outsource lorries showed Cheah / Teik Hua / HUA /
 * Cheah Teik Hua (all one man), JALIA / JALIL (JALIL a typo of Jalia), and
 * case-only JAN / Jan, SHAKTI / Shakti. The owner confirmed the mapping.
 *
 * SCOPE, tight. A name is only remapped on a delivery_order_crew row whose
 * lorry is ONE OF THE OUTSOURCE PLATES (MCF 3084 / W 1591 T / PHG 5628) — where
 * the owner has confirmed these names are these people. A same-named person on
 * any other lorry is never touched. Only the mapped variants change; any other
 * name on these plates is left as-is and printed so it is visible.
 *
 * It also merges the DUPLICATE driver master row "Teik Hua" into the real
 * "Cheah Teik Hua": trips point at the master by id, so the trip rows showed
 * "Teik Hua" until their driver_id is re-pointed. The duplicate row is left
 * inactive (least destructive — nothing is deleted).
 *
 * MODE=plan (default) prints every change and writes nothing. MODE=apply needs
 * CONFIRM="I HAVE REVIEWED THE DRY-RUN", writes, then verifies on a FRESH
 * connection that NO mapped variant remains on the plates and NO trip points at
 * the duplicate driver (it asserts the SHAPE, not a row count).
 *
 * RE-RUN: inert. Each update is guarded on the name still being a variant, which
 * a successful apply makes false, so a second run changes nothing. */
import postgres from 'postgres';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';

// The outsource lorry plates, canonical (letters+digits, upper). A name is only
// remapped on a DO crewed to one of these lorries.
const PLATES = ['MCF3084', 'W1591T', 'PHG5628'];
// Variant (normalised: trimmed, single-spaced, UPPER) -> canonical spelling.
const NAME_MAP = {
  CHEAH: 'Cheah Teik Hua',
  HUA: 'Cheah Teik Hua',
  'TEIK HUA': 'Cheah Teik Hua',
  'CHEAH TEIK HUA': 'Cheah Teik Hua',
  JAN: 'Jan',
  SHAKTI: 'Shakti',
  JALIA: 'Jalia',
  JALIL: 'Jalia', // owner confirmed JALIL is a typo of Jalia (2026-12-02)
  'NG KAR KHENG': 'Ng Kar Kheng',
};
// The duplicate driver master row and the real one it merges into.
const DUP_NAME = 'Teik Hua';
const CANON_NAME = 'Cheah Teik Hua';

const normKey = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
const canonOf = (name) => {
  const c = NAME_MAP[normKey(name)];
  return c && c !== name ? c : null; // null = no change (unmapped or already canonical)
};

const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const onPlate = (c) => c`regexp_replace(upper(coalesce(lorry_plate,'')),'[^A-Z0-9]','','g') IN ${c(PLATES)}`;

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'}`);

  // ── 1. crew name variants on the outsource plates ────────────────────────
  const crew = await sql`
    SELECT id::text AS id, driver_1_name AS d1, driver_2_name AS d2
      FROM scm.delivery_order_crew
     WHERE ${onPlate(sql)}`;
  const changes = []; // { id, col, from, to }
  const unmapped = new Set();
  for (const r of crew) {
    for (const col of ['d1', 'd2']) {
      const name = r[col];
      if (!name || !name.trim()) continue;
      const to = canonOf(name);
      if (to) changes.push({ id: r.id, col: col === 'd1' ? 'driver_1_name' : 'driver_2_name', from: name, to });
      else if (!NAME_MAP[normKey(name)]) unmapped.add(name); // a name we do not merge
    }
  }
  const byMove = new Map();
  for (const c of changes) {
    const k = `${c.col}: "${c.from}" -> "${c.to}"`;
    byMove.set(k, (byMove.get(k) ?? 0) + 1);
  }
  note(`\n=== crew name changes on the outsource plates (${changes.length} field(s)) ===`);
  for (const [k, n] of [...byMove].sort()) note(`  ${String(n).padStart(4)}  ${k}`);
  if (unmapped.size) note(`  left as-is (not in the merge map): ${[...unmapped].sort().join(', ')}`);

  // ── 2. duplicate driver master row ───────────────────────────────────────
  const dup = await sql`SELECT id::text AS id, driver_code FROM scm.drivers WHERE name = ${DUP_NAME}`;
  const canon = await sql`SELECT id::text AS id, driver_code FROM scm.drivers WHERE name = ${CANON_NAME}`;
  if (dup.length !== 1 || canon.length !== 1) {
    throw new Error(`expected exactly ONE "${DUP_NAME}" and ONE "${CANON_NAME}" driver, found ${dup.length} and ${canon.length} — refusing`);
  }
  const dupId = dup[0].id, canonId = canon[0].id;
  const tripsOnDup = await sql`SELECT count(*)::int AS n FROM scm.trips WHERE driver_id = ${dupId}`;
  note(`\n=== duplicate master "${DUP_NAME}" (${dup[0].driver_code}) -> "${CANON_NAME}" (${canon[0].driver_code}) ===`);
  note(`  trips pointing at the duplicate to re-point: ${tripsOnDup[0].n}`);

  if (!changes.length && tripsOnDup[0].n === 0) { note(`\nNothing to merge.`); await sql.end({ timeout: 5 }); return; }
  if (!APPLY) {
    note(`\nPLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    await sql.end({ timeout: 5 });
    return;
  }

  // ── apply ────────────────────────────────────────────────────────────────
  note(`\n=== MERGING ===`);
  let names = 0;
  for (const c of changes) {
    const col = c.col; // a fixed identifier, not user input
    const r = col === 'driver_1_name'
      ? await sql`UPDATE scm.delivery_order_crew SET driver_1_name = ${c.to} WHERE id = ${c.id} AND driver_1_name = ${c.from} RETURNING id`
      : await sql`UPDATE scm.delivery_order_crew SET driver_2_name = ${c.to} WHERE id = ${c.id} AND driver_2_name = ${c.from} RETURNING id`;
    names += r.length;
  }
  note(`  crew name fields updated: ${names} of ${changes.length}`);
  const reTrips = await sql`UPDATE scm.trips SET driver_id = ${canonId} WHERE driver_id = ${dupId} RETURNING id`;
  note(`  trips re-pointed off the duplicate: ${reTrips.length}`);

  await sql.end({ timeout: 5 });

  // ── verify on a FRESH connection (assert the SHAPE) ──────────────────────
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    note(`\n=== VERIFIED ON A FRESH CONNECTION ===`);
    const names1 = await check`SELECT DISTINCT driver_1_name AS n FROM scm.delivery_order_crew WHERE ${onPlate(check)} AND coalesce(driver_1_name,'') <> ''`;
    const names2 = await check`SELECT DISTINCT driver_2_name AS n FROM scm.delivery_order_crew WHERE ${onPlate(check)} AND coalesce(driver_2_name,'') <> ''`;
    const leftover = [...names1, ...names2].map((r) => r.n).filter((n) => canonOf(n));
    note(`  distinct driver names on the plates now: ${[...new Set([...names1, ...names2].map((r) => r.n))].sort().join(', ')}`);
    for (const n of new Set(leftover)) bad(`  still a merge-able variant: "${n}" -> "${canonOf(n)}"`);
    const stillDup = await check`SELECT count(*)::int AS n FROM scm.trips WHERE driver_id = ${dupId}`;
    note(`  trips still pointing at the duplicate: ${stillDup[0].n} (want 0)`);
    if (stillDup[0].n !== 0) bad(`  ${stillDup[0].n} trip(s) still point at the duplicate driver`);
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch(async (e) => {
  bad(e.message);
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
