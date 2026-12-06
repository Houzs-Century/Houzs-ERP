#!/usr/bin/env node
/* Stock given back by a shipped-DO edit at cost 0: give it the cost of the units
   that left, and carry that cost to whatever later drew on it.

   THE DEFECT. Before #5589, lowering or deleting a line on a shipped DO wrote a
   plain IN with no cost. The FIFO trigger opened a lot at 0, and the next DO to
   take that item consumed it at 0, so its cost of goods read 0. Found on
   HC-DO-2610-095: 2 CODY-(K) taken off the DO went back at 0, and the OUT that
   followed in the same bucket shipped at 0.

   CANDIDATE. An IN of a DO (source_doc_type 'DO'), cost 0, whose lot is at cost
   0, NOT marked by repair-do-resync-return-lots.mjs (that repair zeroes the IN on
   purpose and gives the units back to their own lot).

   THE COST. What the same DO's OUT of the same warehouse, item and variant
   consumed: SUM(consumption total) / SUM(consumption qty). REFUSED and printed:
   no such OUT, or one that consumed nothing or only cost-0 lots.

   APPLY, per lot, in one transaction: the lot and its IN take the cost; every
   consumption drawn from the lot takes it too, and the OUT that made that
   consumption goes up by exactly the consumption's qty x cost. The DO lines that
   copy those OUTs are NOT written here: re-run restamp-do-actual-cost.mjs with the
   DOS list this prints (the canonical restamp, which also re-copies the invoice).
   Quantities never change.

   MODE=plan (default) writes nothing. MODE=apply needs
   CONFIRM="COST THE DO RETURN LOTS" and COMPANY_ID. Verified on a fresh
   connection: each lot, IN and consumption reads the cost, and each touched OUT
   moved by exactly the planned amount. Quantities only in public logs.

   RE-RUN: inert. Keyed on lot unit_cost_sen = 0, which apply sets. */
import './lib/public-log-guard.mjs';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

function resolveUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try { return readFileSync('.dev.vars', 'utf8').match(/DATABASE_URL="([^"]+)"/)?.[1]; } catch { return undefined; }
}
const DSN = resolveUrl();
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const CO = Number(process.env.COMPANY_ID || '1');
if (!Number.isInteger(CO) || CO <= 0) { console.error('COMPANY_ID must be a positive integer'); process.exit(2); }
const MODE = (process.env.MODE || 'plan').toLowerCase();
const APPLY = MODE === 'apply' || process.env.APPLY === '1';
const CONFIRM_PHRASE = 'COST THE DO RETURN LOTS';
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });

const candidates = (db) => db`
  SELECT l.id::text AS lot_id, l.qty_received, l.qty_remaining,
         m.id::text AS in_id, m.qty AS in_qty, m.item_code, COALESCE(m.variant_key, '') AS vk,
         m.warehouse_id::text AS wh, w.code AS wh_code, m.source_doc_no, m.created_at,
         (SELECT COALESCE(SUM(c.qty_consumed), 0)::int
            FROM scm.inventory_lot_consumptions c JOIN scm.inventory_movements o ON o.id = c.movement_id
           WHERE o.source_doc_type = 'DO' AND o.source_doc_id = m.source_doc_id AND o.movement_type = 'OUT'
             AND o.company_id = m.company_id AND o.warehouse_id = m.warehouse_id AND o.item_code = m.item_code
             AND COALESCE(o.variant_key, '') = COALESCE(m.variant_key, '')) AS out_qty,
         (SELECT COALESCE(SUM(c.total_cost_sen), 0)::bigint
            FROM scm.inventory_lot_consumptions c JOIN scm.inventory_movements o ON o.id = c.movement_id
           WHERE o.source_doc_type = 'DO' AND o.source_doc_id = m.source_doc_id AND o.movement_type = 'OUT'
             AND o.company_id = m.company_id AND o.warehouse_id = m.warehouse_id AND o.item_code = m.item_code
             AND COALESCE(o.variant_key, '') = COALESCE(m.variant_key, '')) AS out_total
    FROM scm.inventory_lots l
    JOIN scm.inventory_movements m ON m.id = l.movement_id
    LEFT JOIN scm.warehouses w ON w.id = m.warehouse_id
   WHERE m.company_id = ${CO} AND l.company_id = ${CO}
     AND m.source_doc_type = 'DO' AND m.movement_type = 'IN' AND m.qty > 0
     AND COALESCE(m.total_cost_sen, 0) = 0
     AND COALESCE(l.unit_cost_sen, 0) = 0
     AND COALESCE(m.notes, '') NOT LIKE '%[repair 2026-11-10:%'
   ORDER BY m.created_at, m.item_code`;

const drawnFrom = (db, lotId) => db`
  SELECT c.id::text AS c_id, c.movement_id::text AS out_id, c.qty_consumed, c.source_doc_type, c.source_doc_no,
         o.total_cost_sen AS out_total, o.qty AS out_qty
    FROM scm.inventory_lot_consumptions c
    JOIN scm.inventory_movements o ON o.id = c.movement_id
   WHERE c.lot_id = ${lotId}::uuid AND c.company_id = ${CO}
   ORDER BY c.source_doc_no`;

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'} company=${CO}`);
  const rows = await candidates(sql);
  note(`zero-cost DO return lots: ${rows.length}`);
  const fix = [];
  for (const r of rows) {
    const where = `${r.source_doc_no} ${r.item_code}${r.vk ? ` [${r.vk}]` : ''} @${r.wh_code ?? '-'} lot ${r.lot_id.slice(0, 8)} qty ${r.qty_received}/${r.qty_remaining}`;
    if (r.out_qty <= 0) { bad(`  REFUSED ${where}: the DO's own OUT consumed no lot, no cost to carry`); continue; }
    const cost = Math.round(Number(r.out_total) / r.out_qty);
    if (cost <= 0) { bad(`  REFUSED ${where}: the DO's own OUT drew only cost-0 lots`); continue; }
    const drawn = await drawnFrom(sql, r.lot_id);
    note(`  FIX ${where}: cost from ${r.out_qty} consumed unit(s) of its own OUT`);
    for (const d of drawn) note(`      drawn ${d.qty_consumed} by ${d.source_doc_type} ${d.source_doc_no ?? '-'}`);
    if (!drawn.length) note(`      not drawn yet`);
    fix.push({ ...r, cost, drawn });
  }
  const dos = [...new Set(fix.flatMap((r) => r.drawn.filter((d) => d.source_doc_type === 'DO').map((d) => d.source_doc_no)).filter(Boolean))];
  note(`repairable: ${fix.length}, refused: ${rows.length - fix.length}; DOs to restamp after apply: ${dos.length}`);
  if (dos.length) note(`DOS=${dos.join(',')}`);

  if (!APPLY) {
    note(`PLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    await sql.end({ timeout: 5 });
    return;
  }

  const planned = [];
  for (const r of fix) {
    const ok = await sql.begin(async (tx) => {
      const lot = await tx`UPDATE scm.inventory_lots SET unit_cost_sen = ${r.cost}
                            WHERE id = ${r.lot_id}::uuid AND company_id = ${CO} AND COALESCE(unit_cost_sen, 0) = 0 RETURNING id`;
      if (!lot.length) return false;
      await tx`UPDATE scm.inventory_movements SET unit_cost_sen = ${r.cost}, total_cost_sen = qty * ${r.cost}
                WHERE id = ${r.in_id}::uuid AND company_id = ${CO} AND movement_type = 'IN' AND source_doc_type = 'DO'`;
      for (const d of await drawnFrom(tx, r.lot_id)) {
        const add = Number(d.qty_consumed) * r.cost;
        await tx`UPDATE scm.inventory_lot_consumptions SET unit_cost_sen = ${r.cost}, total_cost_sen = ${add}
                  WHERE id = ${d.c_id}::uuid AND company_id = ${CO}`;
        const newTotal = Number(d.out_total ?? 0) + add;
        await tx`UPDATE scm.inventory_movements
                    SET total_cost_sen = ${newTotal}, unit_cost_sen = ${Math.round(newTotal / Number(d.out_qty))}
                  WHERE id = ${d.out_id}::uuid AND company_id = ${CO} AND movement_type = 'OUT'`;
        planned.push({ outId: d.out_id, want: newTotal, cId: d.c_id, cost: r.cost });
      }
      return true;
    });
    note(`  ${ok ? 'OK  ' : 'SKIP'} ${r.source_doc_no} ${r.item_code} lot ${r.lot_id.slice(0, 8)}`);
  }
  await sql.end({ timeout: 5 });

  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    let wrong = 0;
    for (const r of fix) {
      const [row] = await check`SELECT l.unit_cost_sen AS lc, m.unit_cost_sen AS ic, m.total_cost_sen AS it, m.qty
                                  FROM scm.inventory_lots l JOIN scm.inventory_movements m ON m.id = l.movement_id
                                 WHERE l.id = ${r.lot_id}::uuid AND l.company_id = ${CO}`;
      if (!row || Number(row.lc) !== r.cost || Number(row.ic) !== r.cost || Number(row.it) !== Number(row.qty) * r.cost) {
        wrong += 1; bad(`  lot ${r.lot_id.slice(0, 8)}: lot or IN does not read the new cost`);
      }
    }
    for (const p of planned) {
      const [o] = await check`SELECT total_cost_sen FROM scm.inventory_movements WHERE id = ${p.outId}::uuid AND company_id = ${CO}`;
      const [c] = await check`SELECT unit_cost_sen FROM scm.inventory_lot_consumptions WHERE id = ${p.cId}::uuid AND company_id = ${CO}`;
      if (!o || Number(o.total_cost_sen) !== p.want || !c || Number(c.unit_cost_sen) !== p.cost) {
        wrong += 1; bad(`  OUT ${p.outId.slice(0, 8)} or its consumption did not move as planned`);
      }
    }
    const left = await candidates(check);
    note(`verified: ${fix.length} lot(s), ${planned.length} downstream consumption(s); problems ${wrong}; zero-cost DO return lots left ${left.length} (was ${rows.length})`);
    if (dos.length) note(`NEXT: restamp-do-actual-cost.mjs mode=apply DOS=${dos.join(',')}`);
    if (wrong) process.exitCode = 1;
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch(async (e) => {
  bad(e.message);
  try { await sql.end({ timeout: 5 }); } catch { /* closed */ }
  process.exit(1);
});
