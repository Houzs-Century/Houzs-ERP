#!/usr/bin/env node
/* Supplier consignment cost backfill (owner 2026-12-07, C4).

   WHY. A PC Receive opens stock lots at the received price. A Delivery Order
   that ships those units (directly, or after a Stock Transfer) takes its cost
   from the lots. From this PR on, posting the consignment Purchase Invoice
   re-prices the lots to the invoiced price and restamps the DO and its Sales
   Invoice (recostConsignmentForPi). Lots opened before that, or whose PC
   Receive price was edited after the receive, still carry the old cost. This
   brings every PC Receive lot to what the canonical rule says today.

   REUSE, NOT REPLICATION. Plan and apply call the REAL planPcReceiveRecost /
   recostFromPcReceive (src/scm/lib/consignment-recost.ts) over the
   DATABASE_URL pgrest shim, the same transport restamp-do-actual-cost.mjs
   uses. This file holds no costing rule of its own.

   PUBLIC LOG. Counts, document numbers and item codes only: no money, no
   customer names.

   MODE=plan (default): read-only. Per company: PC Receives with lots, lots
   whose cost would move, and the shipped Delivery Orders that consumed them.
   MODE=apply needs CONFIRM="I HAVE REVIEWED THE DRY-RUN". Re-prices each
   PC Receive with a moving lot, then re-plans on a FRESH connection and fails
   unless no lot would move any more.
   Env: DATABASE_URL; COMPANY_ID (optional, one company).

   RE-RUN: inert. A lot already at its target cost is skipped, so a second
   apply moves nothing. */
import './lib/public-log-guard.mjs';
import postgres from 'postgres';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';
const COMPANY = process.env.COMPANY_ID ? Number(process.env.COMPANY_ID) : null;

const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const { planPcReceiveRecost, recostFromPcReceive } = await import('../src/scm/lib/consignment-recost.ts');
const { restampSiFromDo } = await import('../src/scm/lib/recost.ts');
const { pgrestShim } = await import('./lib/pgrest-shim.mjs');

const open = () => postgres(DSN, { ssl: 'require', prepare: false, max: 1 });

async function receives(sql) {
  return COMPANY === null
    ? sql`SELECT DISTINCT r.id::text AS id, r.receive_number, r.company_id
            FROM scm.purchase_consignment_receives r
            JOIN scm.inventory_lots l ON l.source_doc_type = 'PC_RECEIVE' AND l.source_doc_id = r.id
           ORDER BY r.company_id, r.receive_number`
    : sql`SELECT DISTINCT r.id::text AS id, r.receive_number, r.company_id
            FROM scm.purchase_consignment_receives r
            JOIN scm.inventory_lots l ON l.source_doc_type = 'PC_RECEIVE' AND l.source_doc_id = r.id
           WHERE r.company_id = ${COMPANY}
           ORDER BY r.receive_number`;
}

async function shippedDosOf(sql, lotIds) {
  if (lotIds.length === 0) return [];
  const rows = await sql`
    WITH RECURSIVE chain(lot_id, depth) AS (
      SELECT unnest(${lotIds}::uuid[]), 0
      UNION
      SELECT tl.id, c.depth + 1
        FROM chain c
        JOIN scm.inventory_lot_consumptions ct ON ct.lot_id = c.lot_id
        JOIN scm.inventory_movements m ON m.id = ct.movement_id AND m.source_doc_type = 'STOCK_TRANSFER'
        JOIN scm.inventory_lots src ON src.id = c.lot_id
        JOIN scm.inventory_lots tl ON tl.source_doc_type = 'STOCK_TRANSFER' AND tl.source_doc_id = m.source_doc_id
                                  AND tl.item_code = src.item_code AND COALESCE(tl.batch_no, '') = COALESCE(src.batch_no, '')
       WHERE c.depth < 3
    )
    SELECT DISTINCT d.do_number
      FROM chain c
      JOIN scm.inventory_lot_consumptions ct ON ct.lot_id = c.lot_id
      JOIN scm.inventory_movements m ON m.id = ct.movement_id AND m.source_doc_type = 'DO'
      JOIN scm.delivery_orders d ON d.id = m.source_doc_id::uuid
     WHERE UPPER(d.status::text) <> 'CANCELLED'
     ORDER BY d.do_number`;
  return rows.map((r) => r.do_number);
}

async function plan(sql) {
  const sb = pgrestShim(sql, 'scm');
  const out = [];
  for (const r of await receives(sql)) {
    const p = await planPcReceiveRecost(sb, r.id);
    if (sb.__gaps.length) throw new Error(`pgrest shim gap: ${sb.__gaps.join('; ')}`);
    const moving = p ? p.lots.filter((l) => { const c = p.costOf(l); return c !== null && c !== Number(l.unit_cost_sen ?? 0); }) : [];
    out.push({ ...r, lots: p?.lots.length ?? 0, moving });
  }
  return out;
}

const sql = open();
try {
  note(`=== recost-consignment-sold  mode=${APPLY ? 'APPLY' : 'PLAN'}${COMPANY === null ? '' : `  company=${COMPANY}`} ===`);
  const before = await plan(sql);
  const byCo = new Map();
  for (const r of before) {
    const c = byCo.get(r.company_id) ?? { receives: 0, lots: 0, moving: 0 };
    c.receives += 1; c.lots += r.lots; c.moving += r.moving.length;
    byCo.set(r.company_id, c);
  }
  for (const [co, c] of byCo) note(`company ${co}: ${c.receives} PC Receive(s) with lots, ${c.lots} lot(s), ${c.moving} lot(s) whose cost would move`);
  if (byCo.size === 0) note('no PC Receive has stock lots');
  const targets = before.filter((r) => r.moving.length > 0);
  for (const r of targets) {
    const dos = await shippedDosOf(sql, r.moving.map((l) => l.id));
    note(`  ${r.receive_number} (company ${r.company_id}): ${r.moving.length} lot(s) [${[...new Set(r.moving.map((l) => l.item_code))].join(', ')}]; shipped DO(s) to restamp: ${dos.length ? dos.join(', ') : 'none'}`);
  }

  if (!APPLY) {
    note(`PLAN: nothing written. ${targets.length} PC Receive(s) would be re-priced. MODE=apply CONFIRM="${CONFIRM_PHRASE}" applies.`);
  } else {
    const sb = pgrestShim(sql, 'scm');
    for (const r of targets) {
      await recostFromPcReceive(sb, r.id, restampSiFromDo);
      if (sb.__gaps.length) { bad(`pgrest shim gap during ${r.receive_number}: ${sb.__gaps.join('; ')}`); process.exit(1); }
      note(`  re-priced ${r.receive_number}`);
    }
    const fresh = open();
    try {
      const after = await plan(fresh);
      const left = after.filter((r) => r.moving.length > 0);
      if (left.length > 0) {
        bad(`fresh re-read: ${left.length} PC Receive(s) still have lots off their target cost: ${left.map((r) => r.receive_number).join(', ')}`);
        process.exit(1);
      }
      note(`fresh re-read: every PC Receive lot is at its target cost (${after.length} receive(s) checked).`);
    } finally { await fresh.end({ timeout: 5 }); }
  }
} finally {
  await sql.end({ timeout: 5 });
}
