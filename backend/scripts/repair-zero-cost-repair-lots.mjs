#!/usr/bin/env node
/* Repair-warehouse lots minted at cost 0 by a REPAIR purchase return. Find
   them, show them, give each the cost its paired OUT consumed.

   THE DEFECT. A REPAIR return writes an OUT from the source warehouse and an
   IN to the return's repair_warehouse_id (e.g. KL SERVICE). Until the fix in
   lib/purchase-return-stock.ts the IN was the OUT copied with a new warehouse
   and NO unit cost, so the FIFO trigger opened the repair lot at 0. Found on
   2990-PRT-2610-001: lot b8f0269d-..., KL SERVICE, XAMMAR-L(LHF), batch
   2990-PO-2607-018, unit_cost_sen 0 against a PO price of RM 987.50.

   WHAT IS A CANDIDATE. A lot whose movement is a PURCHASE_RETURN IN that does
   not reverse anything (reverses_movement_id IS NULL), into the return's own
   repair_warehouse_id, on a kind = 'REPAIR' return of this company, with
   unit_cost_sen = 0.

   THE COST. The paired OUT is every OUT of the same return with the same item,
   variant and batch. Its cost is what it CONSUMED (inventory_lot_consumptions:
   SUM(total) / SUM(qty)), not its own unit_cost_sen, which a short OUT dilutes.
   An existing lot is one row, so an OUT that drew two lot costs gives it the
   weighted average; new returns get one lot per cost (the code fix).
   REFUSED and printed: no paired OUT, or an OUT that consumed nothing (there is
   no cost to carry; a guess is worse than a visible 0).

   WHAT IS NOT TOUCHED. Anything already drawn FROM the zero-cost lot (a
   transfer back, a sale) consumed it at 0; those consumptions and the movements
   downstream are LISTED per lot and left as they are. The month-end stock close
   (acc/stock-close.ts) replays movement total_cost_sen, so the IN movement's
   total is corrected here too; the plan prints each IN's month.

   MODE=plan (default) prints every row and writes nothing. MODE=apply needs
   CONFIRM="I HAVE REVIEWED THE DRY-RUN" and COMPANY, writes one lot (and its
   IN) at a time, and verifies on a fresh connection that each repaired lot and
   IN now read the new cost.

   PUBLIC LOG. Actions logs on this repository are public: public-log-guard
   redacts every money value there, so the Actions plan shows the rows, the
   quantities and the counts; the costs read in full only on a local run.

   RE-RUN: inert. Keyed on unit_cost_sen = 0, which the repair sets to the consumed cost; refused rows stay refused. */
import './lib/public-log-guard.mjs';
import postgres from 'postgres';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const CO = Number(process.env.COMPANY);
if (!Number.isInteger(CO) || CO <= 0) { console.error('need COMPANY (the company id, e.g. COMPANY=2)'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);
const rm = (sen) => `RM ${(Number(sen) / 100).toFixed(2)}`;

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const candidates = (client) => client`
  SELECT l.id::text AS lot_id, l.qty_received, l.qty_remaining, l.unit_cost_sen AS lot_cost,
         m.id::text AS in_id, m.qty AS in_qty, m.unit_cost_sen AS in_cost, m.total_cost_sen AS in_total,
         to_char(m.movement_date, 'YYYY-MM') AS in_month,
         m.item_code, m.variant_key, m.batch_no, m.source_doc_no,
         pr.id::text AS pr_id, pr.company_id, w.code AS warehouse,
         (SELECT COALESCE(SUM(c.qty_consumed), 0)::int
            FROM scm.inventory_lot_consumptions c
            JOIN scm.inventory_movements o ON o.id = c.movement_id
           WHERE o.source_doc_type = 'PURCHASE_RETURN' AND o.source_doc_id = pr.id
             AND o.movement_type = 'OUT' AND o.company_id = pr.company_id
             AND o.item_code = m.item_code AND o.variant_key = m.variant_key
             AND o.batch_no IS NOT DISTINCT FROM m.batch_no) AS out_consumed_qty,
         (SELECT COALESCE(SUM(c.total_cost_sen), 0)::bigint
            FROM scm.inventory_lot_consumptions c
            JOIN scm.inventory_movements o ON o.id = c.movement_id
           WHERE o.source_doc_type = 'PURCHASE_RETURN' AND o.source_doc_id = pr.id
             AND o.movement_type = 'OUT' AND o.company_id = pr.company_id
             AND o.item_code = m.item_code AND o.variant_key = m.variant_key
             AND o.batch_no IS NOT DISTINCT FROM m.batch_no) AS out_consumed_total,
         (SELECT COUNT(*)::int FROM scm.inventory_movements o
           WHERE o.source_doc_type = 'PURCHASE_RETURN' AND o.source_doc_id = pr.id
             AND o.movement_type = 'OUT' AND o.company_id = pr.company_id
             AND o.item_code = m.item_code AND o.variant_key = m.variant_key
             AND o.batch_no IS NOT DISTINCT FROM m.batch_no) AS out_count
    FROM scm.inventory_lots l
    JOIN scm.inventory_movements m ON m.id = l.movement_id
    JOIN scm.purchase_returns pr ON pr.id = m.source_doc_id
    LEFT JOIN scm.warehouses w ON w.id = l.warehouse_id
   WHERE pr.company_id = ${CO} AND pr.kind = 'REPAIR'
     AND m.company_id = ${CO}
     AND m.source_doc_type = 'PURCHASE_RETURN' AND m.movement_type = 'IN'
     AND m.reverses_movement_id IS NULL
     AND m.warehouse_id = pr.repair_warehouse_id
     AND l.unit_cost_sen = 0
   ORDER BY m.source_doc_no, m.item_code, l.id`;

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'} company=${CO}`);

  const rows = await candidates(sql);
  note(`\n=== ZERO-COST REPAIR LOTS: ${rows.length} ===`);
  if (!rows.length) { note(`\nNothing to repair.`); await sql.end({ timeout: 5 }); return; }

  const fix = [], refuse = [];
  for (const r of rows) {
    if (r.out_count === 0) { refuse.push({ ...r, why: 'no paired OUT on the return (same item, variant, batch)' }); continue; }
    if (r.out_consumed_qty <= 0) { refuse.push({ ...r, why: 'the paired OUT consumed no lot, so there is no cost to carry' }); continue; }
    const cost = Math.round(Number(r.out_consumed_total) / r.out_consumed_qty);
    if (cost <= 0) { refuse.push({ ...r, why: 'the paired OUT consumed lots that were themselves at cost 0' }); continue; }
    fix.push({ ...r, cost });
  }

  note(`\n=== WHAT WOULD CHANGE ===`);
  note(`  company | warehouse | item | batch | return | IN month | lot qty (received/remaining) | old cost -> new cost | value change (remaining)`);
  const byCo = new Map();
  for (const r of fix) {
    const delta = r.qty_remaining * r.cost;
    byCo.set(r.company_id, (byCo.get(r.company_id) ?? 0) + delta);
    note(`  ${r.company_id} | ${r.warehouse ?? '-'} | ${r.item_code}${r.variant_key ? ` [${r.variant_key}]` : ''} | ${r.batch_no ?? '-'} | ${r.source_doc_no} | ${r.in_month} | ${r.qty_received}/${r.qty_remaining} | ${rm(r.lot_cost)} -> ${rm(r.cost)} | +${rm(delta)}  (lot ${r.lot_id}, IN ${r.in_id}, IN total ${rm(r.in_total)} -> ${rm(r.in_qty * r.cost)})`);
  }
  for (const r of refuse) {
    bad(`  ${r.company_id} | ${r.warehouse ?? '-'} | ${r.item_code} | ${r.batch_no ?? '-'} | ${r.source_doc_no} | qty ${r.qty_received}/${r.qty_remaining} | REFUSED — ${r.why} (lot ${r.lot_id})`);
  }

  note(`\n=== ALREADY DRAWN FROM THESE LOTS AT COST 0 (listed, NOT repaired) ===`);
  const lotIds = fix.map((r) => r.lot_id);
  const drawn = lotIds.length ? await sql`
    SELECT c.lot_id::text AS lot_id, c.qty_consumed, c.source_doc_type, c.source_doc_no
      FROM scm.inventory_lot_consumptions c
     WHERE c.lot_id = ANY(${lotIds}::uuid[]) ORDER BY c.lot_id, c.source_doc_no` : [];
  for (const d of drawn) note(`  lot ${d.lot_id}: ${d.qty_consumed} unit(s) by ${d.source_doc_type} ${d.source_doc_no ?? '-'} at cost 0`);
  if (!drawn.length) note(`  none`);

  note(`\n=== TOTAL VALUE CHANGE PER COMPANY (remaining qty x new cost) ===`);
  for (const [co, v] of byCo) note(`  company ${co}: +${rm(v)} over ${fix.filter((r) => r.company_id === co).length} lot(s)`);
  note(`  repairable: ${fix.length}   refused: ${refuse.length}`);

  if (!APPLY) {
    note(`\nPLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    await sql.end({ timeout: 5 });
    return;
  }

  note(`\n=== REPAIRING ${fix.length} LOT(S) ===`);
  let wrote = 0;
  for (const r of fix) {
    const done = await sql.begin(async (tx) => {
      const lot = await tx`
        UPDATE scm.inventory_lots SET unit_cost_sen = ${r.cost}
         WHERE id = ${r.lot_id}::uuid AND company_id = ${CO} AND unit_cost_sen = 0
        RETURNING id`;
      if (!lot.length) return false;
      await tx`
        UPDATE scm.inventory_movements SET unit_cost_sen = ${r.cost}, total_cost_sen = qty * ${r.cost}
         WHERE id = ${r.in_id}::uuid AND company_id = ${CO} AND movement_type = 'IN' AND source_doc_type = 'PURCHASE_RETURN'`;
      return true;
    });
    if (done) wrote += 1;
    note(`  ${done ? 'OK ' : 'SKIP'} ${r.source_doc_no} ${r.item_code} lot ${r.lot_id} -> ${rm(r.cost)}`);
  }
  note(`  written: ${wrote} of ${fix.length}`);

  await sql.end({ timeout: 5 });
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    note(`\n=== VERIFIED ON A FRESH CONNECTION ===`);
    let wrong = 0;
    for (const r of fix) {
      const [row] = await check`
        SELECT l.unit_cost_sen AS lot_cost, m.unit_cost_sen AS in_cost, m.total_cost_sen AS in_total, m.qty AS in_qty
          FROM scm.inventory_lots l JOIN scm.inventory_movements m ON m.id = l.movement_id
         WHERE l.id = ${r.lot_id}::uuid AND l.company_id = ${CO}`;
      const ok = row && Number(row.lot_cost) === r.cost && Number(row.in_cost) === r.cost && Number(row.in_total) === Number(row.in_qty) * r.cost;
      if (!ok) { wrong += 1; bad(`  lot ${r.lot_id}: lot ${row?.lot_cost} / IN ${row?.in_cost} total ${row?.in_total}, expected ${r.cost}`); }
    }
    const left = await candidates(check);
    note(`  repaired lots reading the new cost on lot AND IN: ${fix.length - wrong} of ${fix.length}`);
    note(`  zero-cost repair lots remaining: ${left.length} (was ${rows.length}); ${refuse.length} of those are the refused rows`);
    if (wrong) process.exitCode = 1;
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch(async (e) => {
  bad(e.message);
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
