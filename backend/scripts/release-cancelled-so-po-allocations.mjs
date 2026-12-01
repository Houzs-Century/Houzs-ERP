#!/usr/bin/env node
/* PO allocation slices (mig 0235) that still name a CANCELLED Sales Order.

   Cancelling an order now turns its slices into STOCK slices (so_item_id NULL,
   the "-> STOCK" meaning). Orders cancelled before that change kept theirs, so
   the PO page "Allocations" column still names the dead order. Live example:
   2990-PO-2607-018 shows 2990-SO-2607-024 (qty 1) on both lines.

   A slice is released when its Sales Order line is cancelled, or its Sales
   Order header is CANCELLED. Qty and seq are kept; only the customer goes.
   Every query carries the company predicate on both sides of the join.

   A second, READ-ONLY section lists company-1 hard-bound PO lines (open and
   received) whose purchase_order_items.so_item_id points at a cancelled order.
   This script never changes them: what to do with those links is a pending
   owner decision.

   MODE=plan (default) prints every slice it would release and writes nothing.
   MODE=apply needs CONFIRM="RELEASE CANCELLED SO SLICES TO STOCK", writes one
   slice at a time, and verifies on a fresh connection.
   COMPANIES (default "1,2") picks the companies; each is handled on its own.

   RE-RUN: inert. A released slice has so_item_id NULL, so it no longer matches. */
import postgres from 'postgres';
import {
  HARD_BOUND_COMPANY_ID, boundLinksToCancelled, readSlice, releaseSlice, staleSlices,
} from './lib/cancelled-so-po-allocations.mjs';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const COMPANIES = String(process.env.COMPANIES || '1,2').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
if (COMPANIES.length === 0) { console.error('COMPANIES must list company ids, e.g. 1,2'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'RELEASE CANCELLED SO SLICES TO STOCK';

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const why = (r) => (r.line_cancelled ? 'line cancelled' : `order ${r.so_status}`);

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'} companies=${COMPANIES.join(',')}`);

  const plan = new Map();
  for (const co of COMPANIES) {
    const rows = await staleSlices(sql, co);
    plan.set(co, rows);
    note(`\n=== COMPANY ${co}: ${rows.length} allocation slice(s) naming a cancelled Sales Order ===`);
    for (const r of rows) {
      note(`  co=${r.company_id} ${r.po_number}  ${String(r.item_code ?? '-').padEnd(24)} slice #${r.seq} qty ${r.qty}  -> ${r.so_doc_no} (${r.so_status}; ${why(r)})  slice=${r.id}`);
    }
  }
  note(`\n=== COUNTS PER COMPANY ===`);
  for (const [co, rows] of plan) {
    note(`  company ${co}: ${rows.length} slice(s), ${rows.reduce((s, r) => s + r.qty, 0)} unit(s), ${new Set(rows.map((r) => r.po_number)).size} PO(s), ${new Set(rows.map((r) => r.so_doc_no)).size} cancelled SO(s)`);
  }

  if (COMPANIES.includes(HARD_BOUND_COMPANY_ID)) {
    const links = await boundLinksToCancelled(sql);
    const open = links.filter((r) => r.qty - r.received_qty > 0);
    const received = links.filter((r) => r.received_qty > 0);
    note(`\n=== READ-ONLY: company-1 hard-bound PO lines linked (so_item_id) to a cancelled Sales Order ===`);
    note(`  This script does not change these. They size a separate owner decision.`);
    for (const r of links) {
      note(`  ${r.po_number} (${r.po_status})  ${String(r.item_code ?? '-').padEnd(24)} [${r.item_group ?? '-'}] qty ${r.qty} received ${r.received_qty} open ${Math.max(0, r.qty - r.received_qty)}  -> ${r.so_doc_no} (${r.so_status}; ${why(r)})`);
    }
    note(`  lines: ${links.length}   with open qty: ${open.length} (${open.reduce((s, r) => s + r.qty - r.received_qty, 0)} unit(s))   with received qty: ${received.length} (${received.reduce((s, r) => s + r.received_qty, 0)} unit(s))`);
  }

  const todo = [...plan.values()].flat();
  if (!APPLY) {
    note(`\nPLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    await sql.end({ timeout: 5 });
    return;
  }

  note(`\n=== RELEASING ${todo.length} SLICE(S) TO STOCK ===`);
  let wrote = 0;
  for (const r of todo) {
    const back = await releaseSlice(sql, r);
    wrote += back.length;
    note(`  ${back.length ? 'OK  ' : 'SKIP'} co=${r.company_id} slice=${r.id} ${r.po_number} #${r.seq} was so_item_id=${r.so_item_id} (${r.so_doc_no})`);
  }
  note(`  written: ${wrote} of ${todo.length}`);

  await sql.end({ timeout: 5 });
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  let wrong = 0;
  try {
    note(`\n=== VERIFIED ON A FRESH CONNECTION ===`);
    for (const co of COMPANIES) {
      const left = await staleSlices(check, co);
      for (const r of left) bad(`  co=${co} slice=${r.id} ${r.po_number} still names ${r.so_doc_no}`);
      wrong += left.length;
      note(`  company ${co}: slices still naming a cancelled order: ${left.length} (was ${plan.get(co).length})`);
    }
    for (const r of todo) {
      const [row] = await readSlice(check, r);
      const ok = row && row.so_item_id === null && row.qty === r.qty && row.seq === r.seq;
      if (!ok) { wrong++; bad(`  slice=${r.id}: expected so_item_id NULL qty ${r.qty} seq ${r.seq}, read ${JSON.stringify(row ?? null)}`); }
    }
    note(`  slices read back as STOCK with qty and seq unchanged: ${todo.length} checked, ${wrong} wrong`);
  } finally {
    await check.end({ timeout: 5 });
  }
  if (wrong > 0) process.exit(1);
}

main().catch(async (e) => {
  bad(e.message);
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
