#!/usr/bin/env node
/* Houzs (company 1) orders cancelled before the cancel path moved their POs:
   move the not-yet-received PO lines and allocation slices to the next live
   order that can use them (owner 2026-12-02, question 3, option A). The rule is
   the cancel path's own, from src/scm/lib/relink-cancelled-po.ts.

   MODE=plan (default) reads inside a READ ONLY transaction and writes nothing.
   MODE=apply needs CONFIRM="I HAVE REVIEWED THE PLAN". It writes so_item_id only
   where it is still the cancelled line, reads the PO links again, puts back any
   move whose line now holds another PO too (a cancel running at the same time),
   adds one PO history row per move that stays, queues the allocation recompute,
   and re-reads on a fresh connection.

   In a GitHub Actions log document numbers are hidden (public repository); run
   with a database connection outside Actions to read them.

   Reversal: set so_item_id back to the "from" id printed for each written row.

   RE-RUN: inert for what it moved (those rows now point at live lines and are no
   longer gathered); it only moves rows that have become matchable since. */
import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import {
  RELINK_COMPANY_ID, relinkAuditNote, relinkCandidateOf, relinkGiveBack, relinkIsSofa, relinkSourcesOf,
} from '../src/scm/lib/relink-cancelled-po.ts';
import { planBackfillRelinks } from './lib/cancelled-po-relink-plan.mjs';
import { fieldChange } from '../src/scm/lib/entity-audit.ts';
import { linkedPoSupply } from '../src/scm/lib/hard-bound-batch-binding.ts';
import { SO_UNORDERABLE_STATUSES } from '../src/scm/lib/source-document-gates.ts';
import { buildVariantSummary } from '../src/scm/shared/variant-summary.ts';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const CO = RELINK_COMPANY_ID;
if (process.env.COMPANY && Number(process.env.COMPANY) !== CO) { console.error(`company ${CO} (Houzs) only`); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE PLAN';

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const note = (m) => console.log(m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const UNORDERABLE = [...SO_UNORDERABLE_STATUSES];
const pad = (v, n) => String(v ?? '').slice(0, n).padEnd(n);

/** Every company-1 PO line (not sliced) or slice whose sales line is cancelled
 *  or sits on a CANCELLED order, whatever its PO status: a held-back part of a
 *  sofa set holds the whole set back, as at cancel time. */
async function loadDeadPoRows(c) {
  return c`
    WITH dead AS (
      SELECT i.id, i.doc_no
        FROM scm.mfg_sales_order_items i
        JOIN scm.mfg_sales_orders s ON s.doc_no = i.doc_no AND s.company_id = ${CO}
       WHERE i.company_id = ${CO} AND (i.cancelled OR s.status::text = 'CANCELLED'))
    SELECT 'line' AS kind, poi.id::text AS ref, poi.id::text AS po_item_id, po.id::text AS po_id, po.po_number,
           po.status::text AS po_status, po.purchase_location_id::text AS purchase_location_id,
           poi.qty, poi.received_qty, poi.item_code, poi.item_group, poi.variants, poi.warehouse_id::text AS warehouse_id,
           d.id::text AS from_so_item_id, d.doc_no AS from_doc_no
      FROM scm.purchase_order_items poi
      JOIN dead d ON d.id = poi.so_item_id
      JOIN scm.purchase_orders po ON po.id = poi.purchase_order_id AND po.company_id = ${CO}
     WHERE poi.company_id = ${CO}
       AND NOT EXISTS (SELECT 1 FROM scm.purchase_order_item_allocations a
                        WHERE a.purchase_order_item_id = poi.id AND a.company_id = ${CO})
    UNION ALL
    SELECT 'slice', a.id::text, poi.id::text, po.id::text, po.po_number,
           po.status::text, po.purchase_location_id::text,
           a.qty, poi.received_qty, poi.item_code, poi.item_group, poi.variants, poi.warehouse_id::text,
           d.id::text, d.doc_no
      FROM scm.purchase_order_item_allocations a
      JOIN dead d ON d.id = a.so_item_id
      JOIN scm.purchase_order_items poi ON poi.id = a.purchase_order_item_id AND poi.company_id = ${CO}
      JOIN scm.purchase_orders po ON po.id = poi.purchase_order_id AND po.company_id = ${CO}
     WHERE a.company_id = ${CO}`;
}

/** Live company-1 lines of these item codes, plus every live line of these
 *  sofa orders, with their delivered DO lines (stillOwedOf reads `dos`). */
async function loadLiveLines(c, codes, docs) {
  return c`
    SELECT i.id::text AS id, i.doc_no, i.item_code, i.item_group, i.variants, i.qty, i.warehouse_id::text AS warehouse_id,
           s.status::text AS so_status, s.customer_delivery_date::text AS customer_delivery_date,
           s.amended_delivery_date::text AS amended_delivery_date, s.customer_state, s.sales_location,
           COALESCE((SELECT json_agg(json_build_object('qty', di.qty, 'do', json_build_object('status', dd.status::text)))
                       FROM scm.delivery_order_items di
                       JOIN scm.delivery_orders dd ON dd.id = di.delivery_order_id AND dd.company_id = ${CO}
                      WHERE di.so_item_id = i.id), '[]'::json) AS dos
      FROM scm.mfg_sales_order_items i
      JOIN scm.mfg_sales_orders s ON s.doc_no = i.doc_no AND s.company_id = ${CO}
     WHERE i.company_id = ${CO} AND i.cancelled = false
       AND NOT (s.status::text = ANY(${UNORDERABLE}::text[]))
       AND (i.item_code = ANY(${codes}::text[]) OR i.doc_no = ANY(${docs}::text[]))`;
}

/** loadLinkedPoQty for these lines: direct links of PO lines with no slice,
 *  plus slices; units per linkedPoUnits. */
async function loadHasPo(c, ids) {
  if (ids.length === 0) return new Map();
  const rows = await c`
    SELECT poi.so_item_id::text AS so_item_id, po.po_number, po.status::text AS status, poi.qty, poi.received_qty, NULL::numeric AS slice_qty
      FROM scm.purchase_order_items poi
      JOIN scm.purchase_orders po ON po.id = poi.purchase_order_id
     WHERE poi.company_id = ${CO} AND poi.so_item_id = ANY(${ids}::uuid[])
       AND NOT EXISTS (SELECT 1 FROM scm.purchase_order_item_allocations a
                        WHERE a.purchase_order_item_id = poi.id AND a.company_id = ${CO})
    UNION ALL
    SELECT a.so_item_id::text, po.po_number, po.status::text, poi.qty, poi.received_qty, a.qty
      FROM scm.purchase_order_item_allocations a
      JOIN scm.purchase_order_items poi ON poi.id = a.purchase_order_item_id
      JOIN scm.purchase_orders po ON po.id = poi.purchase_order_id
     WHERE a.company_id = ${CO} AND a.so_item_id = ANY(${ids}::uuid[])`;
  return linkedPoSupply(rows.map((r) => ({
    soItemId: r.so_item_id, poNumber: r.po_number, status: r.status, qty: r.qty == null ? null : Number(r.qty),
    receivedQty: r.received_qty == null ? null : Number(r.received_qty), poVariantKey: '',
    sliceQty: r.slice_qty == null ? null : Number(r.slice_qty),
  })), null).qty;
}

async function gather(tx) {
  const whRows = await tx`SELECT id::text AS id, code, name FROM scm.warehouses WHERE company_id = ${CO}`;
  const stateRows = await tx`SELECT state, warehouse_id::text AS warehouse_id FROM scm.state_warehouse_mappings WHERE company_id = ${CO}`;
  const deadRows = await loadDeadPoRows(tx);
  const masters = { warehouses: [...whRows], stateMappings: [...stateRows] };

  const poRows = deadRows.map((r) => ({
    ref: r.ref, kind: r.kind, poItemId: r.po_item_id, poId: r.po_id, poNumber: r.po_number, qty: Math.max(0, Number(r.qty ?? 0)),
    fromSoItemId: r.from_so_item_id, fromDocNo: r.from_doc_no, poStatus: r.po_status, purchaseLocationId: r.purchase_location_id,
    receivedQty: Number(r.received_qty ?? 0), itemCode: String(r.item_code), itemGroup: r.item_group, variants: r.variants, warehouseId: r.warehouse_id,
  }));
  const rowByRef = new Map(poRows.map((r) => [r.ref, r]));
  note(`PO lines / slices pointing at a cancelled Houzs sales line: ${poRows.length}`);

  const allCodes = [...new Set(poRows.map((r) => r.itemCode))];
  const prodRows = allCodes.length === 0 ? [] : await tx`
    SELECT code, category::text AS category FROM scm.mfg_products WHERE company_id = ${CO} AND code = ANY(${allCodes}::text[])`;
  const catOf = new Map(prodRows.map((p) => [p.code, p.category]));
  const isSofa = (code, group) => relinkIsSofa(catOf.get(String(code ?? '')), group);

  const { sources, skipped } = relinkSourcesOf(poRows, isSofa);

  const codes = [...new Set(sources.map((s) => rowByRef.get(s.ref).itemCode))];
  let live = codes.length === 0 ? [] : await loadLiveLines(tx, codes, []);
  const sofaDocs = [...new Set(live.filter((l) => isSofa(l.item_code, l.item_group)).map((l) => l.doc_no))];
  if (sofaDocs.length > 0) live = await loadLiveLines(tx, codes, sofaDocs);
  const hasPo = await loadHasPo(tx, live.map((l) => l.id));
  const candidates = live.map((l) => relinkCandidateOf({
    ...l, so: { status: l.so_status, customer_delivery_date: l.customer_delivery_date, amended_delivery_date: l.amended_delivery_date, customer_state: l.customer_state, sales_location: l.sales_location },
  }, masters, isSofa(l.item_code, l.item_group), (hasPo.get(l.id) ?? 0) > 0));
  const candById = new Map(candidates.map((c) => [c.id, c]));

  const docs = [...new Set(sources.map((s) => s.fromDocNo))];
  const cancelRows = docs.length === 0 ? [] : await tx`
    SELECT so_doc_no, to_char(max(created_at) AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at
      FROM scm.mfg_so_audit_log
     WHERE company_id = ${CO} AND so_doc_no = ANY(${docs}::text[])
       AND (status_snapshot = 'CANCELLED' OR action ILIKE '%cancel%' OR field_changes::text ILIKE '%cancelled%')
     GROUP BY so_doc_no`;
  const cancelAt = new Map(cancelRows.map((r) => [r.so_doc_no, r.at]));
  const moves = planBackfillRelinks(sources, candidates, cancelAt);
  return { whRows, rowByRef, skipped, sources, candById, cancelAt, moves };
}

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'} company=${CO}`);
  const { whRows, rowByRef, skipped, sources, candById, cancelAt, moves } = await sql.begin('READ ONLY', gather);
  const whName = new Map(whRows.map((w) => [w.id, w.code || w.name]));
  const movedRefs = new Set(moves.map((m) => m.source.ref));

  note(`\n=== PLANNED MOVES (oldest cancel first) ===`);
  const head = `${pad('#', 4)} | ${pad('PO', 18)} | ${pad('item', 18)} | ${pad('variant', 44)} | ${pad('qty', 4)} | ${pad('cancelled SO', 18)} | ${pad('cancelled at', 16)} | ${pad('new SO', 18)} | ${pad('delivery', 10)} | warehouse`;
  note(head);
  note('-'.repeat(head.length));
  moves.forEach((m, i) => {
    const r = rowByRef.get(m.source.ref);
    const c = candById.get(m.toSoItemId);
    const wh = r.warehouseId ?? r.purchaseLocationId;
    note(`${pad(i + 1, 4)} | ${pad(r.poNumber, 18)} | ${pad(r.itemCode, 18)} | ${pad(buildVariantSummary(r.itemGroup, r.variants) || '-', 44)} | ${pad(m.source.qty, 4)} | ${pad(m.source.fromDocNo, 18)} | ${pad(cancelAt.get(m.source.fromDocNo) ?? '-', 16)} | ${pad(m.toDocNo, 18)} | ${pad(c.deliveryDate ?? '-', 10)} | ${whName.get(wh) ?? wh ?? '-'}${r.kind === 'slice' ? ' (slice)' : ''}`);
  });
  const units = moves.reduce((n, m) => n + m.source.qty, 0);
  note(`\nTOTALS: ${moves.length} move(s), ${units} unit(s), ${new Set(moves.map((m) => m.source.poNumber)).size} PO(s), `
    + `${new Set(moves.map((m) => m.source.fromDocNo)).size} cancelled SO(s) -> ${new Set(moves.map((m) => m.toDocNo)).size} live SO(s)`);

  const REASON = {
    'partly-received': 'partly received',
    'blank-variant': 'blank variant (or no warehouse / zero qty)',
    'sofa-set-incomplete': 'sofa set incomplete (another part received, closed or blank)',
  };
  const noMatch = [];
  for (const k of skipped) if (k.reason !== 'po-not-open') noMatch.push({ r: k.row, why: REASON[k.reason] });
  for (const s of sources) if (!movedRefs.has(s.ref)) noMatch.push({ r: rowByRef.get(s.ref), why: s.sofa ? 'no candidate (no whole live sofa set matches)' : 'no candidate' });
  const closed = skipped.filter((k) => k.reason === 'po-not-open').length;
  note(`\n=== OPEN PO LINES THAT DO NOT MOVE: ${noMatch.length} ===`);
  const byWhy = new Map();
  for (const n of noMatch) byWhy.set(n.why, (byWhy.get(n.why) ?? 0) + 1);
  for (const [why, n] of byWhy) note(`  ${n}  ${why}`);
  note(`  (${closed} more sit on a DRAFT / CANCELLED / RECEIVED / CLOSED PO: out of scope, nothing to move)`);
  for (const n of noMatch.sort((a, b) => (a.why < b.why ? -1 : a.why > b.why ? 1 : a.r.poNumber < b.r.poNumber ? -1 : 1))) {
    note(`  ${pad(n.r.poNumber, 18)} ${pad(n.r.itemCode, 18)} ${pad(buildVariantSummary(n.r.itemGroup, n.r.variants) || '-', 40)} qty ${pad(n.r.qty, 3)} recv ${pad(n.r.receivedQty, 3)} ${pad(n.r.fromDocNo, 18)} ${n.why}`);
  }

  if (!APPLY) {
    note(`\nPLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    await sql.end({ timeout: 5 });
    return;
  }

  note(`\n=== WRITING ${moves.length} MOVE(S) ===`);
  const written = await sql.begin(async (tx) => {
    const out = [];
    for (const m of moves) {
      const s = m.source;
      const back = s.kind === 'line'
        ? await tx`UPDATE scm.purchase_order_items SET so_item_id = ${m.toSoItemId}::uuid
                    WHERE id = ${s.ref}::uuid AND company_id = ${CO} AND so_item_id = ${s.fromSoItemId}::uuid
                      AND COALESCE(received_qty, 0) = 0 RETURNING id`
        : await tx`UPDATE scm.purchase_order_item_allocations SET so_item_id = ${m.toSoItemId}::uuid
                    WHERE id = ${s.ref}::uuid AND company_id = ${CO} AND so_item_id = ${s.fromSoItemId}::uuid RETURNING id`;
      note(`  ${back.length === 1 ? 'OK  ' : 'SKIP'} ${s.poNumber} ${s.kind} ${s.ref} from ${s.fromSoItemId} to ${m.toSoItemId}${back.length === 1 ? '' : ' (changed since read)'}`);
      if (back.length === 1) out.push(m);
    }
    return out;
  });

  const heldAfter = await loadHasPo(sql, written.map((m) => m.toSoItemId));
  const { kept, back: putBack } = relinkGiveBack(written, heldAfter);
  await sql.begin(async (tx) => {
    for (const m of putBack) {
      const s = m.source;
      if (s.kind === 'line') {
        await tx`UPDATE scm.purchase_order_items SET so_item_id = ${s.fromSoItemId}::uuid
                  WHERE id = ${s.ref}::uuid AND company_id = ${CO} AND so_item_id = ${m.toSoItemId}::uuid`;
      } else {
        await tx`UPDATE scm.purchase_order_item_allocations SET so_item_id = ${s.fromSoItemId}::uuid
                  WHERE id = ${s.ref}::uuid AND company_id = ${CO} AND so_item_id = ${m.toSoItemId}::uuid`;
      }
      note(`  PUT BACK ${s.poNumber} ${s.ref}: the new line got another PO meanwhile`);
    }
    for (const m of kept) {
      const s = m.source;
      const changes = JSON.stringify([fieldChange(s.kind === 'line' ? 'soItemId' : 'allocation.soItemId', s.fromSoItemId, m.toSoItemId)]);
      await tx`INSERT INTO scm.entity_audit_log (entity_type, entity_id, entity_doc_no, company_id, action, actor_id, actor_name_snapshot, field_changes, source, note)
        VALUES ('PURCHASE_ORDER', ${s.poId}, ${s.poNumber}, ${CO}, 'UPDATE', NULL, NULL, ${changes}::text::jsonb, 'system',
                ${relinkAuditNote(s.fromDocNo, s.qty, m.toDocNo)})`;
    }
    if (kept.length > 0) {
      await tx`INSERT INTO scm.stock_allocation_recompute_queue (job_key, requested_at, reason)
               VALUES ('GLOBAL', now(), ${'backfill-cancelled-po-relink: PO links moved off cancelled orders'})
               ON CONFLICT (job_key) DO UPDATE SET request_token = gen_random_uuid(),
                 requested_at = EXCLUDED.requested_at, reason = EXCLUDED.reason`;
    }
  });
  note(`  kept: ${kept.length} of ${moves.length}; put back: ${putBack.length}`);

  await sql.end({ timeout: 5 });
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  let wrong = 0;
  try {
    note(`\n=== VERIFIED ON A FRESH CONNECTION ===`);
    for (const m of kept) {
      const s = m.source;
      const [row] = s.kind === 'line'
        ? await check`SELECT poi.so_item_id::text AS so_item_id, poi.item_code AS po_code, i.item_code AS so_code, i.company_id, i.cancelled, so.status::text AS so_status
                        FROM scm.purchase_order_items poi
                        LEFT JOIN scm.mfg_sales_order_items i ON i.id = poi.so_item_id
                        LEFT JOIN scm.mfg_sales_orders so ON so.doc_no = i.doc_no AND so.company_id = i.company_id
                       WHERE poi.id = ${s.ref}::uuid`
        : await check`SELECT a.so_item_id::text AS so_item_id, poi.item_code AS po_code, i.item_code AS so_code, i.company_id, i.cancelled, so.status::text AS so_status
                        FROM scm.purchase_order_item_allocations a
                        JOIN scm.purchase_order_items poi ON poi.id = a.purchase_order_item_id
                        LEFT JOIN scm.mfg_sales_order_items i ON i.id = a.so_item_id
                        LEFT JOIN scm.mfg_sales_orders so ON so.doc_no = i.doc_no AND so.company_id = i.company_id
                       WHERE a.id = ${s.ref}::uuid`;
      const [audit] = await check`SELECT 1 AS ok FROM scm.entity_audit_log
                                   WHERE entity_type = 'PURCHASE_ORDER' AND entity_id = ${s.poId} AND company_id = ${CO}
                                     AND note = ${relinkAuditNote(s.fromDocNo, s.qty, m.toDocNo)} LIMIT 1`;
      const problems = [];
      if (row?.so_item_id !== m.toSoItemId) problems.push(`points at ${row?.so_item_id ?? '(nothing)'}, not ${m.toSoItemId}`);
      if (Number(row?.company_id) !== CO) problems.push(`new line is company ${row?.company_id}`);
      if (row?.cancelled !== false || UNORDERABLE.includes(String(row?.so_status ?? '').toUpperCase())) problems.push(`new line is not live (cancelled=${row?.cancelled}, SO ${row?.so_status})`);
      if (String(row?.po_code ?? '').toUpperCase() !== String(row?.so_code ?? '').toUpperCase()) problems.push(`item ${row?.po_code} now serves item ${row?.so_code}`);
      if (!audit) problems.push('no PO history row');
      const held = (await loadHasPo(check, [m.toSoItemId])).get(m.toSoItemId) ?? 0;
      if (held > s.qty) problems.push(`new line holds ${held} PO unit(s), more than the ${s.qty} moved`);
      if (problems.length) { wrong++; bad(`  ${s.poNumber} ${s.ref}: ${problems.join('; ')}`); }
    }
    for (const m of putBack) {
      const s = m.source;
      const [row] = s.kind === 'line'
        ? await check`SELECT so_item_id::text AS so_item_id FROM scm.purchase_order_items WHERE id = ${s.ref}::uuid AND company_id = ${CO}`
        : await check`SELECT so_item_id::text AS so_item_id FROM scm.purchase_order_item_allocations WHERE id = ${s.ref}::uuid AND company_id = ${CO}`;
      if (row?.so_item_id !== s.fromSoItemId) { wrong++; bad(`  ${s.poNumber} ${s.ref}: put back, but points at ${row?.so_item_id ?? '(nothing)'}`); }
    }
    note(`  ${kept.length} kept and ${putBack.length} put back row(s) re-read; ${wrong} wrong`);
  } finally {
    await check.end({ timeout: 5 });
  }
  if (wrong) process.exit(1);
}

main().catch(async (e) => {
  bad(e.message);
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
