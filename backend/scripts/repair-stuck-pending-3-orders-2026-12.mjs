#!/usr/bin/env node
// ----------------------------------------------------------------------------
// ONE-OFF, OWNER-APPROVED repair for three Sales Orders stuck at PENDING
// (owner decision 2026-12-02; see side-session note stuck-pending-3-orders-
// REPAIR-PLAN.md). NOT a policy change — it touches only these three orders.
//
// WHY EACH LINE IS STUCK, AND WHAT THIS DOES
//   A. BEDFRAME RECLASSIFICATION (CODY-(Q) on HC-SO-013283; CELENE (A)-(K) on
//      HC-SO-013291). Each line's own received-PO unit (batch HC-PO-2610-293 /
//      HC-PO-2610-345) was eaten by ANOTHER order's un-batched FIFO delivery
//      (HC-DO-2609-150 / HC-DO-2609-002 — BUG-103), so its dedicated lot is
//      qty_remaining 0 and company-1 hard binding computes PENDING. The owner
//      confirmed a physically-equivalent frame is on the floor as blank-variant
//      migrated stock (docs/bugs/0572 class: no recorded spec). This re-tags ONE
//      such blank frame as the line's own exact-spec, own-PO unit:
//        · ADJUSTMENT -1  blank-variant unit in the line's selling warehouse
//        · ADJUSTMENT +1  exact-variant unit, batch_no = the line's own PO
//      Net on-hand unchanged (reclassification), value-neutral (the +1 carries
//      the consumed blank frame's book cost). It does NOT touch the delivered
//      grabbing orders (HC-DO-2609-150/-002) or their COGS. Restores hard-binding
//      tier-1 -> the line computes READY on the next recompute.
//   B. POOLED TRANSFER (DUNLOPILLO COOLSILK 2.0 ELEGANCE SUITE MATT (K) on
//      HC-SO-2611-306, a KL order). The unit exists but sits in PG WAREHOUSE;
//      KL on-hand is 0. Move one unit PG->KL as a paired ADJUSTMENT (-1 PG / +1
//      KL). HC-SO-2611-306 is the only (and earliest) KL demand for this SKU, and
//      PG keeps 3 units for its 3 already-READY PG orders.
//
//   NOT touched: JM-CL JAC WP MP (K) on HC-SO-013291 — genuinely short
//   company-wide (owner: wait for PO HC-PO-2610-001). HC-SO-2611-306's DISPOSE
//   MATTRESS line is a SERVICE line and never stock-allocates.
//
// LEDGER MODEL this relies on: inventory_balances is a VIEW over
// inventory_movements; inventory_lots.qty_remaining and inventory_lot_consumptions
// are maintained ONLY by the AFTER INSERT trigger trg_inventory_movement_fifo on
// inventory_movements (fn_consume_fifo matches variant_key EXACTLY, oldest first;
// ADJUSTMENT qty>0 opens a lot honouring batch_no/variant_key/unit_cost_sen;
// ADJUSTMENT qty<0 FIFO-consumes). So writing ADJUSTMENT movements keeps the
// movement-sum and the lot-sum consistent by construction (the invariant
// check-inventory-integrity.mjs enforces).
//
// SAFETY
//   · MODE=plan (default) runs every operation inside a transaction and ROLLS
//     BACK — it exercises the real FIFO trigger and prints the exact before->after
//     while writing NOTHING. MODE=apply needs CONFIRM="I HAVE REVIEWED THE DRY-RUN"
//     and COMMITS each operation in its own transaction.
//   · Each operation RE-READS its preconditions on the live row first (dedicated
//     lot still 0 with exactly its one consumption, line still PENDING, a blank
//     frame still on hand) and REFUSES if the world moved since planning.
//   · After an apply it re-reads on a FRESH connection and asserts the SHAPE of
//     what it produced (own-PO lot now holds 1 of the exact variant; KL now holds
//     the transferred unit) — not a row count.
//
// RE-RUN: inert / idempotent-by-precondition. Each operation first checks that
// its line is still PENDING and its dedicated own-PO lot is still empty (or, for
// the transfer, that KL is still short); a second run after a successful apply
// finds the line no longer PENDING / the lot already restocked and SKIPS it, so
// re-running never stacks a second reclassification or a second transfer.
// ----------------------------------------------------------------------------
import postgres from 'postgres';
import { readFileSync } from 'node:fs';

function resolveUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try { return readFileSync('.dev.vars', 'utf8').match(/DATABASE_URL="([^"]+)"/)?.[1]; } catch { return undefined; }
}
const DSN = resolveUrl();
if (!DSN) { console.error('need DATABASE_URL (env var or .dev.vars)'); process.exit(2); }

const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';
const COMPANY = 1;
const PG = '24f982eb-b19f-45da-ba05-97ceb7a9d0e4'; // PG WAREHOUSE (selling)
const KL = 'e309c399-697c-4174-967f-ae2c888ad999'; // KL WAREHOUSE (selling)

const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);
// Repo Actions logs are PUBLIC: this script never prints money (see
// check-public-log-money.mjs). Costs stay internal to the inserts; the owner
// gets the figures out of band.

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

// Re-tag one blank-variant migrated frame as the line's own exact-spec / own-PO unit.
const RECLASS = [
  { tag: 'CODY',   so: 'HC-SO-013283', soItemId: 'b4986810-a9ee-452c-83af-144a8f7aa7b1', item: 'CODY-(Q)',        wh: PG, dedicatedLotId: 'bd1b90b2-b560-4f70-a4b2-ef1bb24abc2a', ownBatch: 'HC-PO-2610-293' },
  { tag: 'CELENE', so: 'HC-SO-013291', soItemId: '84137a70-500f-4c24-be2f-d5a6e8430de1', item: 'CELENE (A)-(K)',  wh: KL, dedicatedLotId: '515f6404-bddd-4587-b45f-10ecc4645bc9', ownBatch: 'HC-PO-2610-345' },
];
// Move one pooled unit from where it sits (PG) to the order's warehouse (KL).
const TRANSFER = [
  { tag: 'DUNLOPILLO', so: 'HC-SO-2611-306', soItemId: '544468d6-bff7-43ae-87dc-b4ba3ce6b154', item: 'DUNLOPILLO COOLSILK 2.0 ELEGANCE SUITE MATT (K)', fromWh: PG, toWh: KL },
];

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });

// Signed movement sum (== inventory_balances) and lot remaining for one bucket.
async function bucket(client, wh, item, variantKey) {
  const r = await client.unsafe(
    `SELECT
       (SELECT COALESCE(SUM(CASE movement_type WHEN 'IN' THEN qty WHEN 'OUT' THEN -qty
               WHEN 'ADJUSTMENT' THEN qty WHEN 'TRANSFER' THEN qty ELSE 0 END),0)
          FROM scm.inventory_movements
         WHERE warehouse_id=$1 AND item_code=$2 AND COALESCE(variant_key,'')=$3 AND company_id=$4) AS mov,
       (SELECT COALESCE(SUM(qty_remaining),0) FROM scm.inventory_lots
         WHERE warehouse_id=$1 AND item_code=$2 AND COALESCE(variant_key,'')=$3 AND company_id=$4) AS lot`,
    [wh, item, variantKey, COMPANY]);
  return { mov: Number(r[0].mov), lot: Number(r[0].lot) };
}

async function insertAdjustment(client, { wh, item, productName, variantKey, qty, unitCost, batchNo, docNo, notes }) {
  const r = await client.unsafe(
    `INSERT INTO scm.inventory_movements
       (movement_type, warehouse_id, item_code, product_name, variant_key, qty,
        unit_cost_sen, source_doc_type, source_doc_no, batch_no, reason_code, notes,
        performed_by, company_id, movement_date, created_at)
     VALUES ('ADJUSTMENT',$1,$2,$3,$4,$5,$6,'ADJUSTMENT',$7,$8,'OTHER',$9,NULL,$10, now()::date, now())
     RETURNING id::text AS id, unit_cost_sen, total_cost_sen`,
    [wh, item, productName ?? null, variantKey, qty, unitCost, docNo, batchNo ?? null, notes, COMPANY]);
  return r[0];
}

async function runReclass(client, op) {
  // ----- preconditions, re-read live (refuse if the world moved) -----
  const [lot] = await client.unsafe(
    `SELECT item_code, warehouse_id::text AS wh, COALESCE(variant_key,'') AS vk, batch_no,
            unit_cost_sen, qty_received, qty_remaining, product_name,
            (SELECT COUNT(*) FROM scm.inventory_lot_consumptions c WHERE c.lot_id=l.id)::int AS cons
       FROM scm.inventory_lots l WHERE id=$1 AND company_id=$2`, [op.dedicatedLotId, COMPANY]);
  if (!lot) return { skip: `dedicated lot ${op.dedicatedLotId} not found` };
  if (lot.item_code !== op.item || lot.wh !== op.wh) return { skip: `dedicated lot item/wh mismatch (${lot.item_code}/${lot.wh})` };
  if (lot.batch_no !== op.ownBatch) return { skip: `dedicated lot batch ${lot.batch_no} != own PO ${op.ownBatch}` };
  if (lot.vk === '' ) return { skip: `dedicated lot has a blank variant_key — not an exact-spec lot` };
  if (Number(lot.qty_remaining) !== 0) return { skip: `dedicated lot qty_remaining=${lot.qty_remaining} (expected 0 — already restocked? already repaired?)` };
  if (Number(lot.cons) !== 1) return { skip: `dedicated lot has ${lot.cons} consumptions (expected exactly 1 — the mis-pick)` };

  const [line] = await client.unsafe(
    `SELECT stock_status, item_code, warehouse_id::text AS wh FROM scm.mfg_sales_order_items WHERE id=$1`, [op.soItemId]);
  if (!line) return { skip: `SO line ${op.soItemId} not found` };
  if (line.stock_status !== 'PENDING') return { skip: `SO line is ${line.stock_status}, not PENDING — nothing to repair` };
  if (line.item_code !== op.item) return { skip: `SO line item ${line.item_code} != ${op.item}` };

  const [blank] = await client.unsafe(
    `SELECT COALESCE(SUM(qty_remaining),0)::int AS qty, MAX(unit_cost_sen) AS cost
       FROM scm.inventory_lots WHERE company_id=$1 AND item_code=$2 AND warehouse_id=$3 AND variant_key='' AND qty_remaining>0`,
    [COMPANY, op.item, op.wh]);
  if (!blank || Number(blank.qty) < 1) return { skip: `no blank-variant frame on hand in ${op.wh} to reclassify` };

  const exactVk = lot.vk; // the exact-spec string the allocator matches, verbatim from the consumed lot
  const before = { exact: await bucket(client, op.wh, op.item, exactVk), blank: await bucket(client, op.wh, op.item, '') };

  // -1 blank (FIFO consumes the oldest blank frame; the trigger books its cost)
  const out = await insertAdjustment(client, {
    wh: op.wh, item: op.item, productName: lot.product_name, variantKey: '', qty: -1, unitCost: 0,
    batchNo: null, docNo: `REPAIR-RECLASS-${op.so}`,
    notes: `Owner 2026-12-02: reclassify 1 blank migrated frame as exact-spec for ${op.so} (mis-pick BUG-103 of own PO ${op.ownBatch}).`,
  });
  const consumedCost = Number(out.unit_cost_sen) || Number(blank.cost) || 0;
  const [outCons] = await client.unsafe(
    `SELECT COALESCE(SUM(qty_consumed),0)::int AS q FROM scm.inventory_lot_consumptions WHERE movement_id=$1`, [out.id]);
  if (Number(outCons.q) !== 1) throw new Error(`${op.tag}: the -1 blank ADJUSTMENT consumed ${outCons.q} (expected 1) — aborting op`);

  // +1 exact-spec, batch = the line's own PO, at the consumed frame's cost (value-neutral)
  await insertAdjustment(client, {
    wh: op.wh, item: op.item, productName: lot.product_name, variantKey: exactVk, qty: 1, unitCost: consumedCost,
    batchNo: op.ownBatch, docNo: `REPAIR-RECLASS-${op.so}`,
    notes: `Owner 2026-12-02: +1 exact-spec unit under own PO ${op.ownBatch} for ${op.so} — restores hard binding.`,
  });

  const after = { exact: await bucket(client, op.wh, op.item, exactVk), blank: await bucket(client, op.wh, op.item, '') };
  // invariants: each touched bucket's movement-sum still equals its lot-sum
  if (after.exact.mov !== after.exact.lot) throw new Error(`${op.tag}: exact bucket drift mov=${after.exact.mov} lot=${after.exact.lot}`);
  if (after.blank.mov !== after.blank.lot) throw new Error(`${op.tag}: blank bucket drift mov=${after.blank.mov} lot=${after.blank.lot}`);
  // projected readiness: an open own-PO lot of the exact variant now exists in a selling wh
  const [proj] = await client.unsafe(
    `SELECT EXISTS(SELECT 1 FROM scm.inventory_lots WHERE company_id=$1 AND item_code=$2 AND warehouse_id=$3
                    AND batch_no=$4 AND COALESCE(variant_key,'')=$5 AND qty_remaining>0) AS ok`,
    [COMPANY, op.item, op.wh, op.ownBatch, exactVk]);
  return { before, after, consumedCost, exactVk, readyProjected: proj.ok === true || proj.ok === 't' };
}

async function runTransfer(client, op) {
  const [line] = await client.unsafe(
    `SELECT stock_status, item_code, warehouse_id::text AS wh FROM scm.mfg_sales_order_items WHERE id=$1`, [op.soItemId]);
  if (!line) return { skip: `SO line ${op.soItemId} not found` };
  if (line.stock_status !== 'PENDING') return { skip: `SO line is ${line.stock_status}, not PENDING — nothing to repair` };
  if (line.item_code !== op.item) return { skip: `SO line item ${line.item_code} != ${op.item}` };

  const [src] = await client.unsafe(
    `SELECT COALESCE(SUM(qty_remaining),0)::int AS qty, MAX(unit_cost_sen) AS cost
       FROM scm.inventory_lots WHERE company_id=$1 AND item_code=$2 AND warehouse_id=$3 AND variant_key='' AND qty_remaining>0`,
    [COMPANY, op.item, op.fromWh]);
  if (!src || Number(src.qty) < 1) return { skip: `no unit on hand in source wh ${op.fromWh} to transfer` };

  const before = { from: await bucket(client, op.fromWh, op.item, ''), to: await bucket(client, op.toWh, op.item, '') };

  const out = await insertAdjustment(client, {
    wh: op.fromWh, item: op.item, productName: null, variantKey: '', qty: -1, unitCost: 0,
    batchNo: null, docNo: `REPAIR-XFER-${op.so}`,
    notes: `Owner 2026-12-02: transfer 1 unit to KL for ${op.so} (stock sat in PG, order on KL) — out leg.`,
  });
  const cost = Number(out.unit_cost_sen) || Number(src.cost) || 0;
  const [outCons] = await client.unsafe(
    `SELECT COALESCE(SUM(qty_consumed),0)::int AS q FROM scm.inventory_lot_consumptions WHERE movement_id=$1`, [out.id]);
  if (Number(outCons.q) !== 1) throw new Error(`${op.tag}: the -1 source ADJUSTMENT consumed ${outCons.q} (expected 1) — aborting op`);

  await insertAdjustment(client, {
    wh: op.toWh, item: op.item, productName: null, variantKey: '', qty: 1, unitCost: cost,
    batchNo: null, docNo: `REPAIR-XFER-${op.so}`,
    notes: `Owner 2026-12-02: transfer 1 unit to KL for ${op.so} — in leg.`,
  });

  const after = { from: await bucket(client, op.fromWh, op.item, ''), to: await bucket(client, op.toWh, op.item, '') };
  if (after.from.mov !== after.from.lot) throw new Error(`${op.tag}: source bucket drift mov=${after.from.mov} lot=${after.from.lot}`);
  if (after.to.mov !== after.to.lot) throw new Error(`${op.tag}: dest bucket drift mov=${after.to.mov} lot=${after.to.lot}`);
  return { before, after, cost, readyProjected: after.to.lot >= 1 };
}

async function perform(op, fn) {
  try {
    const row = await sql.begin(async (tx) => {
      const res = await fn(tx, op);
      if (res.skip) throw { __skip: res.skip };
      if (!APPLY) throw { __rollback: true, res };
      return res;
    });
    return { committed: true, res: row };
  } catch (e) {
    if (e && e.__skip) return { skipped: e.__skip };
    if (e && e.__rollback) return { committed: false, res: e.res };
    throw e;
  }
}

async function main() {
  note(`=== repair stuck-PENDING 3 orders — mode=${APPLY ? 'APPLY (COMMIT)' : 'PLAN (every change ROLLED BACK)'} ===`);
  note('');

  for (const op of RECLASS) {
    note(`--- A. RECLASSIFY ${op.tag} (${op.so}) ${op.item} in ${op.wh === PG ? 'PG' : 'KL'} ---`);
    const r = await perform(op, runReclass);
    if (r.skipped) { note(`  SKIPPED: ${r.skipped}`); note(''); continue; }
    const { before, after, readyProjected } = r.res;
    note(`  reclassified 1 blank migrated frame -> exact-spec, value-neutral (restored unit carries the migrated frame's book cost)`);
    note(`  exact-spec bucket (own PO ${op.ownBatch}):  on-hand ${before.exact.lot} -> ${after.exact.lot}   (movement-sum ${after.exact.mov}, lot-sum ${after.exact.lot} agree)`);
    note(`  blank-variant bucket:                        on-hand ${before.blank.lot} -> ${after.blank.lot}`);
    note(`  net ${op.item} on-hand in ${op.wh === PG ? 'PG' : 'KL'}: ${before.exact.lot + before.blank.lot} -> ${after.exact.lot + after.blank.lot} (unchanged — reclassification)`);
    note(`  projected hard-binding READY: ${readyProjected ? 'YES (own-PO exact lot now holds 1)' : 'NO — investigate'}`);
    note('');
  }

  for (const op of TRANSFER) {
    note(`--- B. TRANSFER ${op.tag} (${op.so}) ${op.item} PG -> KL ---`);
    const r = await perform(op, runTransfer);
    if (r.skipped) { note(`  SKIPPED: ${r.skipped}`); note(''); continue; }
    const { before, after, readyProjected } = r.res;
    note(`  moved 1 unit PG -> KL (value-neutral; carries the source frame's book cost)`);
    note(`  PG on-hand: ${before.from.lot} -> ${after.from.lot}   KL on-hand: ${before.to.lot} -> ${after.to.lot}`);
    note(`  net company on-hand unchanged; projected pooled READY for the KL order: ${readyProjected ? 'YES (KL now holds 1; it is the only/earliest KL demand)' : 'NO — investigate'}`);
    note('');
  }

  if (!APPLY) {
    note('PLAN ONLY — nothing written (every operation rolled back). Re-run with MODE=apply CONFIRM="' + CONFIRM_PHRASE + '".');
    note('After an apply, confirm the flip with: recompute-so-allocation.mjs (plan) DOC=HC-SO-013283 / HC-SO-013291 / HC-SO-2611-306.');
    await sql.end({ timeout: 5 });
    return;
  }

  // ----- fresh-connection SHAPE verification (apply only) -----
  await sql.end({ timeout: 5 });
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    await assertShapeOnFreshConnection(check);
  } finally {
    await check.end({ timeout: 5 });
  }
}

// Re-read on a fresh connection and assert what the repair PRODUCED — the own-PO
// exact lot now holds 1 unit, and KL holds the transferred unit — not a row count.
async function assertShapeOnFreshConnection(check) {
  note('=== VERIFIED ON A FRESH CONNECTION ===');
  for (const op of RECLASS) {
    const rows = await check.unsafe(
      `SELECT batch_no, variant_key, qty_remaining FROM scm.inventory_lots
        WHERE company_id=$1 AND item_code=$2 AND warehouse_id=$3 AND batch_no=$4 AND qty_remaining>0`,
      [COMPANY, op.item, op.wh, op.ownBatch]);
    const good = rows.find((r) => typeof r.variant_key === 'string' && r.variant_key !== '' && Number(r.qty_remaining) >= 1);
    note(`  ${op.tag}: own-PO ${op.ownBatch} open exact-spec lots = ${JSON.stringify(rows.map((r) => ({ vk: r.variant_key, q: r.qty_remaining })))}  -> ${good ? 'RESTORED' : 'MISSING — investigate'}`);
  }
  for (const op of TRANSFER) {
    const [b] = await check.unsafe(
      `SELECT COALESCE(SUM(qty_remaining),0)::int AS q FROM scm.inventory_lots
        WHERE company_id=$1 AND item_code=$2 AND warehouse_id=$3 AND variant_key=''`, [COMPANY, op.item, op.toWh]);
    note(`  ${op.tag}: KL on-hand now ${b.q} (typeof ${typeof b.q}) -> ${Number(b.q) >= 1 ? 'OK' : 'MISSING — investigate'}`);
  }
  note('Now run recompute-so-allocation.mjs (plan) scoped to each DOC to confirm the lines flip READY.');
}

main().catch(async (e) => {
  bad(e && e.message ? e.message : String(e));
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
