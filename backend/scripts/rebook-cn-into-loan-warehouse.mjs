#!/usr/bin/env node
/* Re-book the goods of Consignment Notes posted BEFORE the ON LOAN warehouse
   existed into that warehouse (owner 2026-12-08, step A3).

   WHY. From the ON LOAN change on, a shipped Consignment Note writes two legs:
   OUT of the source warehouse and the same units IN to the company's hidden ON
   LOAN warehouse, so the goods with the customer are still on the books. Notes
   shipped earlier wrote only the OUT: their goods left the books. This script
   writes the missing IN for each of them, nothing else.

   WHAT ONE NOTE GETS. Per item and variant:
     units = net OUT this note booked from its source warehouses
           - units its live Consignment Returns already brought back
           - units already in ON LOAN for this note (a re-run finds them)
   at the value that left the source (OUT cost less any IN reversal), so the
   total stock value rises by exactly what the note took off it. A note whose
   units are all accounted for is skipped.

   MODE=plan (default) prints counts and item codes only and writes nothing.
   MODE=apply needs CONFIRM="REBOOK CONSIGNMENT NOTES INTO ON LOAN", writes one
   IN per note and item, and re-reads every note on a FRESH connection to check
   its ON LOAN units now equal its target.

   Public log: counts, item codes and warehouse codes only. No document number,
   customer or amount.

   RE-RUN: inert once applied. The target subtracts what ON LOAN already holds
   for the note, so a second run plans zero rows. */
import postgres from 'postgres';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const CO = Number(process.env.COMPANY || 1);
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'REBOOK CONSIGNMENT NOTES INTO ON LOAN';
const SHIPPED = ['LOADED', 'DISPATCHED', 'IN_TRANSIT', 'SIGNED', 'DELIVERED', 'INVOICED'];

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

/** Per note and item: what ON LOAN should hold and what it holds now. */
async function planFor(client, loanWh) {
  const notes = await client`
    SELECT d.id::text AS id, d.do_number, d.status::text AS status
      FROM scm.consignment_delivery_orders d
     WHERE d.company_id = ${CO} AND upper(d.status::text) = ANY(${SHIPPED})`;
  if (notes.length === 0) return { notes, rows: [] };
  const ids = notes.map((n) => n.id);
  const moves = await client`
    SELECT m.source_doc_id::text AS doc, m.movement_type::text AS t, m.warehouse_id::text AS wh,
           m.item_code, coalesce(m.variant_key, '') AS vk, m.batch_no, m.qty::int AS qty,
           coalesce(m.total_cost_sen, m.qty * coalesce(m.unit_cost_sen, 0))::bigint AS value, m.product_name
      FROM scm.inventory_movements m
     WHERE m.company_id = ${CO} AND m.source_doc_id::text = ANY(${ids})
       AND m.source_doc_type IN ('CS_DO', 'STOCK_TRANSFER')`;
  const returned = await client`
    SELECT ri.consignment_do_item_id::text AS note_line, di.consignment_delivery_order_id::text AS doc,
           di.item_code, ri.qty_returned::int AS qty
      FROM scm.consignment_delivery_return_items ri
      JOIN scm.consignment_delivery_returns r ON r.id = ri.consignment_delivery_return_id
      JOIN scm.consignment_delivery_order_items di ON di.id = ri.consignment_do_item_id
     WHERE r.company_id = ${CO} AND upper(r.status::text) <> 'CANCELLED'
       AND di.consignment_delivery_order_id::text = ANY(${ids})`;
  const back = new Map();
  for (const r of returned) back.set(`${r.doc}::${r.item_code}`, (back.get(`${r.doc}::${r.item_code}`) ?? 0) + Number(r.qty ?? 0));

  const acc = new Map();
  for (const m of moves) {
    const k = `${m.doc}::${m.item_code}::${m.vk}`;
    let a = acc.get(k);
    if (!a) { a = { doc: m.doc, item: m.item_code, vk: m.vk, out: 0, value: 0, loan: 0, name: m.product_name, batches: new Set() }; acc.set(k, a); }
    const q = Number(m.qty ?? 0);
    if (m.wh === loanWh) { a.loan += m.t === 'IN' ? q : m.t === 'OUT' ? -q : 0; continue; }
    if (m.t === 'OUT') { a.out += q; a.value += Number(m.value); a.batches.add(m.batch_no ?? ''); }
    if (m.t === 'IN') { a.out -= q; a.value -= Number(m.value); }
  }
  const rows = [];
  for (const a of acc.values()) {
    const returnedQty = Math.min(Math.max(0, a.out), back.get(`${a.doc}::${a.item}`) ?? 0);
    const target = Math.max(0, a.out - returnedQty);
    const unit = a.out > 0 ? Math.round(a.value / a.out) : 0;
    rows.push({ ...a, returnedQty, target, need: target - a.loan, unit, batch: a.batches.size === 1 ? ([...a.batches][0] || null) : null });
  }
  return { notes, rows };
}

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'} company=${CO}`);
  const wh = await sql`SELECT id::text AS id, code FROM scm.warehouses WHERE company_id = ${CO} AND type::text = 'loan' ORDER BY code LIMIT 1`;
  if (wh.length === 0) {
    note('No ON LOAN warehouse for this company yet (migration not applied). Nothing to plan.');
    await sql.end({ timeout: 5 });
    return;
  }
  const loanWh = wh[0].id;
  note(`ON LOAN warehouse: ${wh[0].code}`);

  const { notes, rows } = await planFor(sql, loanWh);
  note(`shipped Consignment Notes: ${notes.length}`);
  const todo = rows.filter((r) => r.need > 0);
  const over = rows.filter((r) => r.need < 0);
  const done = rows.filter((r) => r.need === 0 && r.target > 0);
  let i = 0;
  const ordinal = new Map(notes.map((n) => [n.id, ++i]));
  for (const r of rows.sort((a, b) => (ordinal.get(a.doc) ?? 0) - (ordinal.get(b.doc) ?? 0) || a.item.localeCompare(b.item))) {
    note(`  note #${ordinal.get(r.doc)} ${r.item}${r.vk ? ` [${r.vk}]` : ''}: shipped ${r.out}, returned ${r.returnedQty}, on loan now ${r.loan}, target ${r.target} -> ${r.need > 0 ? `book ${r.need} IN` : r.need < 0 ? `REFUSED (ON LOAN holds ${-r.need} more than the target)` : 'nothing'}`);
  }
  note(`rows to book: ${todo.length} (${todo.reduce((s, r) => s + r.need, 0)} units across ${new Set(todo.map((r) => r.doc)).size} notes); already on loan: ${done.length}; refused: ${over.length}`);
  for (const r of over) bad(`  note #${ordinal.get(r.doc)} ${r.item}: ON LOAN already holds more than this note shipped; not touched`);

  if (!APPLY) {
    note(`PLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    await sql.end({ timeout: 5 });
    return;
  }

  const docNo = new Map(notes.map((n) => [n.id, n.do_number]));
  let wrote = 0;
  for (const r of todo) {
    const back = await sql`
      INSERT INTO scm.inventory_movements
        (company_id, movement_type, warehouse_id, item_code, variant_key, product_name, qty, unit_cost_sen,
         batch_no, source_doc_type, source_doc_id, source_doc_no, notes, movement_date)
      VALUES (${CO}, 'IN', ${loanWh}, ${r.item}, ${r.vk}, ${r.name}, ${r.need}, ${r.unit},
              ${r.batch}, 'STOCK_TRANSFER', ${r.doc}, ${docNo.get(r.doc) ?? r.doc},
              'Consignment Note: goods on loan to the customer (re-booked, A3)',
              (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date)
      RETURNING id::text AS id`;
    wrote += back.length;
  }
  note(`written: ${wrote} of ${todo.length}`);
  await sql.end({ timeout: 5 });

  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    note('=== VERIFIED ON A FRESH CONNECTION ===');
    const after = await planFor(check, loanWh);
    const off = after.rows.filter((r) => r.need !== 0);
    const lots = await check`
      SELECT count(*)::int AS n FROM scm.inventory_lots
       WHERE warehouse_id::text = ${loanWh} AND qty_remaining > 0`;
    for (const r of off) bad(`  ${r.item}: ON LOAN holds ${r.loan}, target ${r.target}`);
    note(`notes whose ON LOAN units differ from the target: ${new Set(off.map((r) => r.doc)).size}; open ON LOAN lots: ${lots[0].n}`);
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch(async (e) => {
  bad(e.message);
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
