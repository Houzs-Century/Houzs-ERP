#!/usr/bin/env node
/* One-off stock repair — HC-DO-2609-035's CELENE consumption, mis-attributed to
   another order's PO lot.

   SYMPTOM (owner, 2026-12-02). HC-PO-2611-214 was raised for Mrs Ooi
   (HC-SO-2611-109). Its single CELENE (A)-(Q) unit — fabric PC151-03, gap 14",
   divan 8", leg 1", total 23" — was received 2026-12-02 09:50:20 and consumed
   two seconds later (09:50:22) by HC-DO-2609-035, a delivery for a DIFFERENT
   customer, Zaleha / HC-SO-012287. The PO's Assigned-SO column therefore showed
   Mrs Ooi's PO "delivered to HC-SO-012287", and Mrs Ooi's CELENE had no stock.

   CAUSE. Zaleha's order has its own PO, HC-PO-009857, but it was imported from
   AutoCount and brought in only spec-less opening-balance (AC_CUTOVER) stock,
   which the configured-bed allocator cannot match to her spec'd DO. Her DO sat
   LOADED from 2026-09-10 waiting for an exact-spec CELENE lot; the first and
   only one to appear was Mrs Ooi's PO lot, which the receipt-time allocator
   consumed for the oldest waiting demand.

   FIX (owner choice B, 2026-12-02: keep Zaleha's SENT invoice cost at RM585,
   do not reopen it). Re-point Zaleha's DO consumption off Mrs Ooi's PO lot and
   onto a spec-less AC_CUTOVER CELENE lot in the SAME warehouse — where her unit
   physically came from — at the SAME cost (RM585), so nothing on Zaleha's side
   (invoice, movement, consumption cost) changes. That frees Mrs Ooi's PO lot
   back to qty_remaining 1 so her delivery can take it.

   RESIDUAL (accepted under choice B). The snapshot lot is booked at RM1,380/unit
   but one unit leaves it costed RM585, so RM795 of value stays on the snapshot
   pool's remaining qty. That is the deliberate cost of not reopening the issued
   invoice; it is not reconciled here.

   SCOPE. Exactly three rows, all pinned by id and guarded: one consumption row,
   two lots. Refuses unless the live state matches what the plan was written
   against (lot still consumed, qtys as expected, same warehouse, company 1).
   Touches no invoice, no movement, no other document. The OUT movement carries
   no batch (the lot link lives only in the consumption), so it needs no change.

   MODE=plan (default) prints the three rows' before/after and writes nothing.
   MODE=apply needs CONFIRM="I HAVE REVIEWED THE DRY-RUN", writes in one
   transaction, then re-reads on a FRESH connection to verify the swap by shape.

   RE-RUN: inert. Keyed on the consumption still pointing at the FROM lot; once
   swapped the guard finds nothing to do and the script exits clean. */
// PUBLIC repo: Actions logs are world-readable, so this guard redacts money in CI. MUST be the first import.
import "./lib/public-log-guard.mjs";
import postgres from 'postgres';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const CO = Number(process.env.COMPANY || 1);
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';

// The exact rows this one-off repair touches (prod, 2026-12-02). Pinned by id so
// the script can only ever act on this one incident.
const DO_NO      = 'HC-DO-2609-035';
const ITEM       = 'CELENE (A)-(Q)';
const FROM_LOT   = 'bb32d1be-c36b-4e0c-8608-626f93033443'; // Mrs Ooi's PO HC-PO-2611-214 lot (to be freed)
const FROM_BATCH = 'HC-PO-2611-214';
const TO_LOT     = 'c59ad43e-579a-4129-8919-f921f2e5bd71'; // spec-less AC_CUTOVER snapshot, KL warehouse
const WAREHOUSE  = 'e309c399-697c-4174-967f-ae2c888ad999'; // both lots live here
const EXPECT_COST = 58500; // RM585, Zaleha's booked cost — stays unchanged

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad  = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);
const rm = (sen) => `RM${(Number(sen) / 100).toFixed(2)}`;

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

async function readState(client) {
  const cons = await client`
    SELECT c.id::text AS id, c.lot_id::text AS lot_id, c.qty_consumed, c.unit_cost_sen,
           c.warehouse_id::text AS warehouse_id
      FROM scm.inventory_lot_consumptions c
     WHERE c.source_doc_no = ${DO_NO} AND c.item_code = ${ITEM} AND c.company_id = ${CO}`;
  const lot = async (id) => (await client`
    SELECT id::text AS id, batch_no, item_code, qty_received, qty_remaining,
           warehouse_id::text AS warehouse_id, source_doc_type, unit_cost_sen
      FROM scm.inventory_lots WHERE id = ${id}`)[0] ?? null;
  return { cons, fromLot: await lot(FROM_LOT), toLot: await lot(TO_LOT) };
}

function check({ cons, fromLot, toLot }) {
  // Already repaired (or never present): no consumption on the FROM lot.
  if (cons.length === 0 || cons.every((c) => c.lot_id !== FROM_LOT)) return { done: true };

  const problems = [];
  if (cons.length !== 1) problems.push(`expected 1 consumption for ${DO_NO}/${ITEM}, found ${cons.length}`);
  const c = cons.find((x) => x.lot_id === FROM_LOT);
  if (Number(c.qty_consumed) !== 1) problems.push(`consumption qty ${c.qty_consumed}, expected 1`);
  if (Number(c.unit_cost_sen) !== EXPECT_COST) problems.push(`consumption cost ${c.unit_cost_sen}, expected ${EXPECT_COST}`);
  if (c.warehouse_id !== WAREHOUSE) problems.push(`consumption warehouse ${c.warehouse_id}, expected ${WAREHOUSE}`);

  if (!fromLot) problems.push(`FROM lot ${FROM_LOT} not found`);
  else {
    if (fromLot.batch_no !== FROM_BATCH) problems.push(`FROM lot batch ${fromLot.batch_no}, expected ${FROM_BATCH}`);
    if (fromLot.item_code !== ITEM) problems.push(`FROM lot item ${fromLot.item_code}`);
    if (Number(fromLot.qty_remaining) !== 0) problems.push(`FROM lot qty_remaining ${fromLot.qty_remaining}, expected 0`);
    if (fromLot.warehouse_id !== WAREHOUSE) problems.push(`FROM lot warehouse ${fromLot.warehouse_id}`);
  }

  if (!toLot) problems.push(`TO lot ${TO_LOT} not found`);
  else {
    if (toLot.source_doc_type !== 'AC_CUTOVER') problems.push(`TO lot source ${toLot.source_doc_type}, expected AC_CUTOVER`);
    if (toLot.item_code !== ITEM) problems.push(`TO lot item ${toLot.item_code}`);
    if (Number(toLot.qty_remaining) < 1) problems.push(`TO lot qty_remaining ${toLot.qty_remaining}, need >= 1`);
    if (toLot.warehouse_id !== WAREHOUSE) problems.push(`TO lot warehouse ${toLot.warehouse_id}`);
  }
  return { done: false, problems, c, fromLot, toLot };
}

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'} company=${CO}`);
  const v = check(await readState(sql));
  if (v.done) { note('Nothing to do — the consumption is no longer on the FROM lot (already repaired).'); await sql.end({ timeout: 5 }); return; }
  if (v.problems.length) {
    for (const p of v.problems) bad(`  ${p}`);
    bad('Live state does not match the plan — refusing. Re-investigate before running.');
    await sql.end({ timeout: 5 }); process.exit(1);
  }

  note(`\n=== PLAN: re-point ${DO_NO} / ${ITEM} ===`);
  note(`  consumption ${v.c.id}:  lot ${FROM_LOT} -> ${TO_LOT}   (qty 1, cost ${rm(EXPECT_COST)} unchanged)`);
  note(`  lot ${FROM_LOT} (Mrs Ooi PO ${FROM_BATCH}):  qty_remaining 0 -> 1   (freed for HC-SO-2611-109)`);
  note(`  lot ${TO_LOT} (snapshot AC_CUTOVER):  qty_remaining ${v.toLot.qty_remaining} -> ${Number(v.toLot.qty_remaining) - 1}`);
  note(`  Zaleha's invoice / movement / cost: UNTOUCHED (${rm(EXPECT_COST)}).`);
  note(`  Residual (choice B): snapshot booked ${rm(v.toLot.unit_cost_sen)}/unit, one leaves at ${rm(EXPECT_COST)} -> ${rm(v.toLot.unit_cost_sen - EXPECT_COST)} stays on the snapshot pool.`);

  if (!APPLY) { note(`\nPLAN ONLY: nothing written. Re-run MODE=apply CONFIRM="${CONFIRM_PHRASE}".`); await sql.end({ timeout: 5 }); return; }

  note(`\n=== APPLYING (one transaction) ===`);
  await sql.begin(async (tx) => {
    const u1 = await tx`UPDATE scm.inventory_lot_consumptions SET lot_id = ${TO_LOT}
                         WHERE id = ${v.c.id} AND lot_id = ${FROM_LOT} AND company_id = ${CO}`;
    if (u1.count !== 1) throw new Error(`consumption update touched ${u1.count} rows, expected 1`);
    const u2 = await tx`UPDATE scm.inventory_lots SET qty_remaining = qty_remaining + 1
                         WHERE id = ${FROM_LOT} AND qty_remaining = 0`;
    if (u2.count !== 1) throw new Error(`FROM lot update touched ${u2.count} rows, expected 1`);
    const u3 = await tx`UPDATE scm.inventory_lots SET qty_remaining = qty_remaining - 1
                         WHERE id = ${TO_LOT} AND qty_remaining >= 1`;
    if (u3.count !== 1) throw new Error(`TO lot update touched ${u3.count} rows, expected 1`);
  });

  // Verify on a FRESH connection, by shape.
  const verify = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    const after = await readState(verify);
    const errs = [];
    const c = after.cons.find((x) => x.id === v.c.id);
    if (!c || c.lot_id !== TO_LOT) errs.push('consumption not on TO lot after apply');
    if (!after.fromLot || Number(after.fromLot.qty_remaining) !== 1) errs.push(`FROM lot qty_remaining ${after.fromLot?.qty_remaining}, expected 1`);
    const wantTo = Number(v.toLot.qty_remaining) - 1;
    if (!after.toLot || Number(after.toLot.qty_remaining) !== wantTo) errs.push(`TO lot qty_remaining ${after.toLot?.qty_remaining}, expected ${wantTo}`);
    if (errs.length) { for (const e of errs) bad(`  VERIFY ${e}`); process.exitCode = 1; }
    else note(`\nVERIFIED: ${FROM_BATCH} lot freed to 1, consumption on the snapshot lot, Zaleha's invoice untouched. Mrs Ooi's DO can now load this unit.`);
  } finally { await verify.end({ timeout: 5 }); }
  await sql.end({ timeout: 5 });
}

main().catch((e) => { bad(String(e?.stack || e)); process.exit(1); });
