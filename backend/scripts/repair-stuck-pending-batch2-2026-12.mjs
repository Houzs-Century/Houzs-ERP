#!/usr/bin/env node
// ----------------------------------------------------------------------------
// BATCH 2 — one-off, owner-approved repair for three more bound bedframe lines
// stuck at PENDING, same family as repair-stuck-pending-3-orders-2026-12.mjs
// (owner decision 2026-12-02; side-session note stuck-pending-batch2-PLAN.md).
// NOT a policy change — it touches only these three lines.
//
// Each line's own received-PO unit was consumed by another order's un-batched
// FIFO delivery (BUG-103), so its dedicated lot is empty and company-1 hard
// binding computes PENDING. The owner confirmed a physically-equivalent frame
// is on the floor as blank-variant migrated stock. This re-tags ONE such blank
// frame as the line's own exact-spec, own-PO unit:
//   · ADJUSTMENT -1  blank-variant unit in the line's selling warehouse
//   · ADJUSTMENT +1  exact-variant unit, batch_no = the line's own PO
// Restores hard-binding tier-1 -> the line computes READY on the next recompute.
//
// LINES (all company 1):
//   · JAGER-(K)  HC-SO-008815  PG  own PO HC-PO-2610-327  — the PG blank lot is
//       carried at RM0 (migrated no-cost), so its +1 takes the PO cost 43000 sen
//       (owner: "用采购单成本 RM430 … 正确估值"). Inventory +RM430, NOT net-zero.
//   · JAGER-(Q)  HC-SO-008815  PG  own PO HC-PO-2610-327  — net-zero (PG blank cost).
//   · DIVAN ONLY-(K) HC-SO-013038 KL own PO HC-PO-009858 — net-zero (KL blank cost).
//       No lot exists under that (old) PO batch anywhere, so the +1 CREATES the KL
//       own-batch lot; its variant_key is the line's computeVariantKey, verified by
//       the projected-readiness check below (an own-PO exact lot must appear).
//
// LEDGER MODEL: inventory_balances is a VIEW over inventory_movements;
// inventory_lots.qty_remaining & inventory_lot_consumptions are maintained ONLY
// by trg_inventory_movement_fifo (AFTER INSERT): ADJUSTMENT qty>0 opens a lot
// honouring batch_no/variant_key/unit_cost_sen; ADJUSTMENT qty<0 FIFO-consumes
// (variant_key matched EXACTLY). Writing ADJUSTMENT movements keeps movement-sum
// == lot-sum by construction (the invariant check-inventory-integrity enforces).
//
// SAFETY: MODE=plan (default) runs each op in a transaction and ROLLS BACK —
// exercises the real trigger, prints before->after, writes NOTHING. MODE=apply
// needs CONFIRM="I HAVE REVIEWED THE DRY-RUN" and COMMITs per op. Each op
// RE-READS its preconditions first and REFUSES if the world moved. After an
// apply it re-reads on a FRESH connection and asserts the shape it produced.
//
// RE-RUN: inert / idempotent-by-precondition. Each op first checks its line is
// still PENDING and its own received-PO unit is still off-hand (received>0,
// own-batch on-hand 0); after a successful apply the line is no longer PENDING
// (or the own-batch lot now holds stock), so a second run SKIPS it — re-running
// never stacks a second reclassification.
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
const PG = '24f982eb-b19f-45da-ba05-97ceb7a9d0e4';
const KL = 'e309c399-697c-4174-967f-ae2c888ad999';

const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);
// Repo Actions logs are PUBLIC: this script never prints money (costs stay
// internal to the inserts; the owner gets the figures out of band).

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

// exactVk = the line's computeVariantKey (verbatim; the allocator matches lot
// variant_key as an exact string). dedicatedLotId present when a consumed own-PO
// lot exists to shape-check; plusCost forces the +1 cost (else the consumed
// blank's booked cost → net-zero).
const RECLASS = [
  { tag: 'JAGER-(K)', so: 'HC-SO-008815', soItemId: '5bdd2ee5-cd03-404d-a260-b07507198693', item: 'JAGER-(K)', wh: PG, ownBatch: 'HC-PO-2610-327', exactVk: 'fabriccode=pc151-01|gap=12"|divanheight=8"|legheight=0"|totalheight=20"', dedicatedLotId: '6caca04d-91de-4658-9322-921cbfff65d3', plusCost: 43000 },
  { tag: 'JAGER-(Q)', so: 'HC-SO-008815', soItemId: '07eba2fb-9abb-446e-8543-330854af9be4', item: 'JAGER-(Q)', wh: PG, ownBatch: 'HC-PO-2610-327', exactVk: 'fabriccode=pc151-01|gap=12"|divanheight=8"|legheight=0"|totalheight=20"', dedicatedLotId: 'acc9d6ae-b643-4b06-a3ee-c902f871340a', plusCost: null },
  { tag: 'DIVAN ONLY-(K)', so: 'HC-SO-013038', soItemId: 'ca86d90d-b287-4fa8-ab85-06a942ed22f8', item: 'DIVAN ONLY-(K)', wh: KL, ownBatch: 'HC-PO-009858', exactVk: 'fabriccode=pc151-03|gap=12"|divanheight=8"|legheight=0"|totalheight=20"', dedicatedLotId: null, plusCost: null },
];

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });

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

async function insertAdjustment(client, { wh, item, variantKey, qty, unitCost, batchNo, docNo, notes }) {
  const r = await client.unsafe(
    `INSERT INTO scm.inventory_movements
       (movement_type, warehouse_id, item_code, variant_key, qty, unit_cost_sen,
        source_doc_type, source_doc_no, batch_no, reason_code, notes, performed_by,
        company_id, movement_date, created_at)
     VALUES ('ADJUSTMENT',$1,$2,$3,$4,$5,'ADJUSTMENT',$6,$7,'OTHER',$8,NULL,$9, now()::date, now())
     RETURNING id::text AS id, unit_cost_sen`,
    [wh, item, variantKey, qty, unitCost, docNo, batchNo ?? null, notes, COMPANY]);
  return r[0];
}

async function runReclass(client, op) {
  const [line] = await client.unsafe(
    `SELECT stock_status, item_code, warehouse_id::text AS wh FROM scm.mfg_sales_order_items WHERE id=$1`, [op.soItemId]);
  if (!line) return { skip: `SO line ${op.soItemId} not found` };
  if (line.stock_status !== 'PENDING') return { skip: `SO line is ${line.stock_status}, not PENDING — nothing to repair` };
  if (line.item_code !== op.item || line.wh !== op.wh) return { skip: `SO line item/wh mismatch (${line.item_code}/${line.wh})` };

  // PO-backed + consumed: the line's own PO received a unit and none of that batch is on hand anywhere.
  const [po] = await client.unsafe(
    `SELECT COALESCE(SUM(poi.received_qty),0)::int AS recv
       FROM scm.purchase_order_items poi JOIN scm.purchase_orders po ON po.id=poi.purchase_order_id
      WHERE poi.company_id=$1 AND poi.so_item_id=$2 AND po.po_number=$3`, [COMPANY, op.soItemId, op.ownBatch]);
  if (!po || Number(po.recv) < 1) return { skip: `own PO ${op.ownBatch} shows received_qty ${po?.recv ?? 0} (<1)` };
  const [onhand] = await client.unsafe(
    `SELECT COALESCE(SUM(qty_remaining),0)::int AS q FROM scm.inventory_lots
      WHERE company_id=$1 AND item_code=$2 AND batch_no=$3`, [COMPANY, op.item, op.ownBatch]);
  if (Number(onhand.q) !== 0) return { skip: `own-batch ${op.ownBatch} still has ${onhand.q} on hand (not the consumed case)` };

  if (op.dedicatedLotId) {
    const [dl] = await client.unsafe(
      `SELECT COALESCE(variant_key,'') AS vk, batch_no, qty_remaining, warehouse_id::text AS wh, item_code,
              (SELECT COUNT(*) FROM scm.inventory_lot_consumptions c WHERE c.lot_id=l.id)::int AS cons
         FROM scm.inventory_lots l WHERE id=$1 AND company_id=$2`, [op.dedicatedLotId, COMPANY]);
    if (!dl) return { skip: `dedicated lot ${op.dedicatedLotId} not found` };
    if (dl.item_code !== op.item || dl.wh !== op.wh || dl.batch_no !== op.ownBatch) return { skip: `dedicated lot item/wh/batch mismatch` };
    if (dl.vk !== op.exactVk) return { skip: `dedicated lot vk "${dl.vk}" != expected exactVk` };
    if (Number(dl.qty_remaining) !== 0) return { skip: `dedicated lot qty_remaining=${dl.qty_remaining} (expected 0)` };
    if (Number(dl.cons) < 1) return { skip: `dedicated lot has ${dl.cons} consumptions (expected >=1)` };
  }

  const [blank] = await client.unsafe(
    `SELECT COALESCE(SUM(qty_remaining),0)::int AS qty FROM scm.inventory_lots
      WHERE company_id=$1 AND item_code=$2 AND warehouse_id=$3 AND variant_key='' AND qty_remaining>0`,
    [COMPANY, op.item, op.wh]);
  if (!blank || Number(blank.qty) < 1) return { skip: `no blank-variant frame on hand in the selling wh to reclassify` };

  const before = { exact: await bucket(client, op.wh, op.item, op.exactVk), blank: await bucket(client, op.wh, op.item, '') };

  const out = await insertAdjustment(client, {
    wh: op.wh, item: op.item, variantKey: '', qty: -1, unitCost: 0, batchNo: null,
    docNo: `REPAIR-RECLASS-${op.so}`,
    notes: `Owner 2026-12-02: reclassify 1 blank migrated frame as exact-spec for ${op.so} (mis-pick of own PO ${op.ownBatch}).`,
  });
  // Read the cost the FIFO trigger BOOKED (an AFTER-INSERT trigger — RETURNING on
  // the INSERT would give the pre-trigger value, i.e. the 0 we passed), plus how
  // much it actually consumed.
  const [outRow] = await client.unsafe(
    `SELECT m.unit_cost_sen,
            (SELECT COALESCE(SUM(qty_consumed),0) FROM scm.inventory_lot_consumptions c WHERE c.movement_id=m.id)::int AS cons
       FROM scm.inventory_movements m WHERE m.id=$1`, [out.id]);
  const bookedCost = Number(outRow.unit_cost_sen) || 0;
  if (Number(outRow.cons) !== 1) throw new Error(`${op.tag}: the -1 blank ADJUSTMENT consumed ${outRow.cons} (expected 1) — aborting op`);

  const plusCost = op.plusCost != null ? op.plusCost : bookedCost;
  if (!(plusCost > 0)) throw new Error(`${op.tag}: +1 unit cost resolved to ${plusCost} (<=0) — aborting rather than minting a zero-cost lot`);
  await insertAdjustment(client, {
    wh: op.wh, item: op.item, variantKey: op.exactVk, qty: 1, unitCost: plusCost, batchNo: op.ownBatch,
    docNo: `REPAIR-RECLASS-${op.so}`,
    notes: `Owner 2026-12-02: +1 exact-spec unit under own PO ${op.ownBatch} for ${op.so} — restores hard binding.`,
  });

  const after = { exact: await bucket(client, op.wh, op.item, op.exactVk), blank: await bucket(client, op.wh, op.item, '') };
  // Consistency = MY op moved each bucket's movement-sum and lot-sum by the SAME
  // delta (exact +1/+1, blank -1/-1). Absolute mov==lot would wrongly reject a
  // bucket that was ALREADY drifted by a prior un-batched mis-pick (balances-vs-
  // lots divergence, backfill-fifo-divergence territory) — pre-existing, not ours.
  const preDrift = (before.exact.mov !== before.exact.lot) || (before.blank.mov !== before.blank.lot);
  const dEM = after.exact.mov - before.exact.mov, dEL = after.exact.lot - before.exact.lot;
  const dBM = after.blank.mov - before.blank.mov, dBL = after.blank.lot - before.blank.lot;
  if (dEM !== 1 || dEL !== 1) throw new Error(`${op.tag}: exact bucket delta mov ${dEM} / lot ${dEL} (expected +1/+1)`);
  if (dBM !== -1 || dBL !== -1) throw new Error(`${op.tag}: blank bucket delta mov ${dBM} / lot ${dBL} (expected -1/-1)`);
  const [proj] = await client.unsafe(
    `SELECT EXISTS(SELECT 1 FROM scm.inventory_lots WHERE company_id=$1 AND item_code=$2 AND warehouse_id=$3
                    AND batch_no=$4 AND COALESCE(variant_key,'')=$5 AND qty_remaining>0) AS ok`,
    [COMPANY, op.item, op.wh, op.ownBatch, op.exactVk]);
  return { before, after, preDrift, netZero: op.plusCost == null, readyProjected: proj.ok === true || proj.ok === 't' };
}

async function perform(op) {
  try {
    const row = await sql.begin(async (tx) => {
      const res = await runReclass(tx, op);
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
  note(`=== repair batch-2 (3 reclassifications) — mode=${APPLY ? 'APPLY (COMMIT)' : 'PLAN (every change ROLLED BACK)'} ===`);
  note('');
  for (const op of RECLASS) {
    note(`--- ${op.tag} (${op.so}) in ${op.wh === PG ? 'PG' : 'KL'}, own PO ${op.ownBatch} ---`);
    const r = await perform(op);
    if (r.skipped) { note(`  SKIPPED: ${r.skipped}`); note(''); continue; }
    const { before, after, preDrift, netZero, readyProjected } = r.res;
    if (preDrift) note(`  NOTE pre-existing balances-vs-lots drift on this item's buckets (an earlier un-batched mis-pick) — NOT caused by this op; it is preserved, not worsened (clean up separately via the ledger-divergence repair).`);
    note(`  valuation: ${netZero ? 'net-zero (restored unit carries the migrated frame book cost)' : '+1 at PO cost (blank was zero-cost; inventory value rises by the PO cost — owner-approved correction)'}`);
    note(`  exact-spec bucket (own PO ${op.ownBatch}): on-hand ${before.exact.lot} -> ${after.exact.lot}  (movement-sum ${after.exact.mov}, lot-sum ${after.exact.lot} agree)`);
    note(`  blank-variant bucket:                       on-hand ${before.blank.lot} -> ${after.blank.lot}`);
    note(`  net ${op.item} on-hand in ${op.wh === PG ? 'PG' : 'KL'}: ${before.exact.lot + before.blank.lot} -> ${after.exact.lot + after.blank.lot} (unchanged — reclassification)`);
    note(`  projected hard-binding READY: ${readyProjected ? 'YES (own-PO exact lot now holds 1)' : 'NO — investigate'}`);
    note('');
  }

  if (!APPLY) {
    note('PLAN ONLY — nothing written (every op rolled back). Re-run with MODE=apply CONFIRM="' + CONFIRM_PHRASE + '".');
    note('After an apply, a global recompute flips these three READY; it also clears the stale-flag lines (HC-SO-012854 HAPPI+NTYR, HC-SO-013038 NTYR).');
    await sql.end({ timeout: 5 });
    return;
  }

  await sql.end({ timeout: 5 });
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try { await assertShapeOnFreshConnection(check); } finally { await check.end({ timeout: 5 }); }
}

// Re-read on a FRESH connection and assert what the repair PRODUCED — each line's
// own-PO exact lot now holds >=1 of a non-blank variant — not a row count.
async function assertShapeOnFreshConnection(check) {
  note('=== VERIFIED ON A FRESH CONNECTION ===');
  for (const op of RECLASS) {
    const rows = await check.unsafe(
      `SELECT variant_key, qty_remaining FROM scm.inventory_lots
        WHERE company_id=$1 AND item_code=$2 AND warehouse_id=$3 AND batch_no=$4 AND qty_remaining>0`,
      [COMPANY, op.item, op.wh, op.ownBatch]);
    const good = rows.find((r) => typeof r.variant_key === 'string' && r.variant_key !== '' && Number(r.qty_remaining) >= 1);
    note(`  ${op.tag}: own-PO ${op.ownBatch} open exact-spec lots = ${JSON.stringify(rows.map((r) => ({ vk: r.variant_key, q: r.qty_remaining })))} -> ${good ? 'RESTORED' : 'MISSING — investigate'}`);
  }
  note('Now run a global recompute (apply) to flip these READY and clear the stale-flag lines.');
}

main().catch(async (e) => {
  bad(e && e.message ? e.message : String(e));
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
