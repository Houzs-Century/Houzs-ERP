#!/usr/bin/env node
// place-stranded-amendment-charges.mjs — a charge line that a change request
// added after the order's Delivery Order, and that no live DO carries, goes onto
// the order's one open DO through the app's own code.
//
// WHY. Until PR #6392 approving a change request inserted an added charge
// (transport, disposal, repack) on the order only, so the DO, and the invoice
// made from the DO, never carried it. #6392 places new ones when they are
// approved. This places the ones stranded before it, named orders only, each on
// the owner's word (2026-12-08, HC-SO-009970 「加上去」: RM 150 transport the
// customer paid, its DO without it, no invoice yet).
//
// WHAT IT CALLS. The approval's own steps, under tsx over lib/pgrest-shim.mjs:
// planAmendmentChargeAdds picks the DO (one open DO takes the charge; several
// open DOs, or a DO with a live Sales Invoice or Delivery Return, are refused
// and named), placeAmendmentChargeLines writes the DO line, the DO's totals and
// its audit row (addChargeLineToDo, as Edit after DO does), and
// syncSoDeliveredFromDo re-reads the order's delivery status. Nothing is
// hand-made. AutoCount is not told: the shim suppresses it by default.
//
// HOW. DOC_NOS names the orders; there is no sweep. MODE=plan (the default)
// runs each order inside a transaction and ROLLS IT BACK, printing the lines it
// would place, the DO they go on, that DO's line count after, the order's status
// and live invoice count after, and the plan's id. MODE=apply (APPLY=1) needs
// CONFIRM="PUT THE STRANDED CHARGES ON THEIR DELIVERY ORDER" and the plan's
// PLAN_ID: it stops, writing nothing, if the selection is no longer the plan's,
// then commits each order in its own transaction; a shim gap rolls that order
// back. Then a FRESH connection re-reads each placed line: one live DO line
// carries it, on the planned DO, with the order line's qty, unit price and
// discount, and that DO's total is the sum of its lines.
//
// RE-RUN: harmless. A placed charge is on a live DO, so it is not selected again.
//
// Env: COMPANY_ID (1 = Houzs Century), DOC_NOS (comma list, at most 10),
//      DATABASE_URL, PLAN_ID (apply).
//   COMPANY_ID=1 DOC_NOS=HC-SO-009970 npx tsx scripts/place-stranded-amendment-charges.mjs
//   COMPANY_ID=1 DOC_NOS=HC-SO-009970 PLAN_ID=<from the plan> MODE=apply CONFIRM="PUT THE STRANDED CHARGES ON THEIR DELIVERY ORDER" npx tsx scripts/place-stranded-amendment-charges.mjs
import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import { pgrestShim } from './lib/pgrest-shim.mjs';
import { planId, strandedChargeLines } from './lib/stranded-amendment-charges.mjs';
import { isServiceLine } from '../src/scm/shared/service-sku.ts';
import { placeAmendmentChargeLines, planAmendmentChargeAdds } from '../src/scm/lib/so-amendment-charge-do.ts';
import { syncSoDeliveredFromDo } from '../src/scm/lib/so-delivery-sync.ts';

const MODE = String(process.env.MODE || 'plan').trim().toLowerCase();
const APPLY = MODE === 'apply' || process.env.APPLY === '1';
const PHRASE = 'PUT THE STRANDED CHARGES ON THEIR DELIVERY ORDER';
const COMPANY_ID = Number(process.env.COMPANY_ID);
const MAX_DOCS = 10;
const ACTOR = { id: null, name: 'Claude, for the owner (2026-12-08)' };

const stop = (msg, code = 1) => { console.error(msg); process.exit(code); };
if (!Number.isInteger(COMPANY_ID) || COMPANY_ID <= 0) stop('COMPANY_ID is required (1 = Houzs Century).', 2);
const DOC_NOS = [...new Set(String(process.env.DOC_NOS ?? '').split(',').map((s) => s.trim()).filter(Boolean))];
if (DOC_NOS.length === 0) stop('DOC_NOS is required: this places the orders it is given, never a sweep.', 2);
if (DOC_NOS.length > MAX_DOCS) stop(`DOC_NOS names ${DOC_NOS.length} orders; at most ${MAX_DOCS} per run.`, 2);
const confirm = (process.env.CONFIRM ?? '').trim();
if (APPLY && confirm !== PHRASE) stop(`CONFIRM must be exactly "${PHRASE}" to apply. Nothing was written.`, 2);
const PLAN_ID = (process.env.PLAN_ID ?? '').trim();
if (APPLY && !/^[0-9a-f]{12}$/.test(PLAN_ID)) stop('PLAN_ID (the id the plan printed) is required to apply. Nothing was written.', 2);
if (!process.env.DATABASE_URL) stop('DATABASE_URL is not set.', 2);

/* A DATE comes back as its 'YYYY-MM-DD' text, as PostgREST hands it to the app
   (redate-late-card-payments.mjs): the DO line copies the order line's date. */
const DATE_AS_TEXT = { dateText: { to: 1082, from: [1082], serialize: (x) => x, parse: (x) => x } };
const connect = () => postgres(process.env.DATABASE_URL, { ssl: 'require', prepare: false, max: 1, types: DATE_AS_TEXT });
const isCharge = (l) => isServiceLine({ itemGroup: l.item_group, itemCode: l.item_code });
const codesOf = (lines) => lines.map((l) => String(l.item_code ?? ''));
const money = (sen) => `RM ${(Number(sen) / 100).toFixed(2)}`;

/** The order's state the plan reports before and after: status and live invoices. */
async function orderState(db, docNo) {
  const [so] = await db`
    SELECT status::text AS status FROM scm.mfg_sales_orders WHERE company_id = ${COMPANY_ID} AND doc_no = ${docNo}`;
  const [si] = await db`
    SELECT count(*)::int AS n FROM scm.sales_invoices
     WHERE company_id = ${COMPANY_ID} AND so_doc_no = ${docNo} AND upper(status::text) <> 'CANCELLED'`;
  return { status: so?.status ?? null, invoices: si?.n ?? 0 };
}

// ── Plan ─────────────────────────────────────────────────────────────────────
const pg = connect();
const orders = [];
const refused = [];
const planGaps = [];
for (const docNo of DOC_NOS) {
  const [so] = await pg`
    SELECT status::text AS status FROM scm.mfg_sales_orders WHERE company_id = ${COMPANY_ID} AND doc_no = ${docNo}`;
  if (!so) { refused.push(`${docNo}: no such order in company ${COMPANY_ID}`); continue; }
  if (String(so.status).toUpperCase() === 'CANCELLED') { refused.push(`${docNo}: cancelled`); continue; }
  const lines = [...await pg`
    SELECT id::text AS id, item_code, item_group, qty, cancelled
      FROM scm.mfg_sales_order_items WHERE company_id = ${COMPANY_ID} AND doc_no = ${docNo}`];
  if (lines.length === 0) { refused.push(`${docNo}: the order has no lines`); continue; }
  const carried = await pg`
    SELECT DISTINCT di.so_item_id::text AS id
      FROM scm.delivery_order_items di
      JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
     WHERE d.company_id = ${COMPANY_ID} AND upper(d.status::text) <> 'CANCELLED'
       AND di.so_item_id::text IN ${pg(lines.map((l) => l.id))}`;
  const stranded = strandedChargeLines(lines, carried.map((r) => r.id), isCharge);
  if (stranded.length === 0) { refused.push(`${docNo}: no charge line is off its Delivery Orders`); continue; }
  const plan = await planAmendmentChargeAdds(pgrestShim(pg, 'scm', { gaps: planGaps }), docNo, COMPANY_ID, codesOf(stranded));
  if (!plan.ok) { refused.push(`${docNo}: ${plan.body.error}: ${plan.body.message}`); continue; }
  if (!plan.target) { refused.push(`${docNo}: no live Delivery Order yet; the charge goes on the first one`); continue; }
  orders.push({ docNo, lines: stranded, target: plan.target, before: await orderState(pg, docNo) });
}
if (planGaps.length) stop(`The shim cannot read what the plan needs: ${planGaps.join('; ')}. Nothing was written.`);

const placements = orders.flatMap((o) => o.lines.map((l) => ({ docNo: o.docNo, soItemId: l.id, doId: o.target.id })));
const id = planId(placements);
console.log(`${APPLY ? 'APPLY' : 'PLAN (each order rolled back)'}: company ${COMPANY_ID}, ${placements.length} charge line(s) on ${orders.length} order(s), ${refused.length} order(s) refused or with nothing to place`);
for (const r of refused) console.log(`  refused: ${r}`);
for (const o of orders) {
  for (const l of o.lines) console.log(`  ${o.docNo}: ${l.item_code} x${l.qty} -> ${o.target.do_number} (${o.target.status})`);
}
console.log(`PLAN_ID=${id}`);
if (APPLY && id !== PLAN_ID) stop(`The selection is not the plan's (PLAN_ID ${PLAN_ID}, now ${id}). Plan again. Nothing was written.`);
if (orders.length === 0) { await pg.end({ timeout: 5 }); process.exit(0); }

// ── Place, one order per transaction ─────────────────────────────────────────
class PlanRollback extends Error { constructor(result) { super('plan: rolled back'); this.result = result; } }

async function placeOne(o) {
  const run = async (tx) => {
    const gaps = [];
    const sb = pgrestShim(tx, 'scm', { gaps });
    const again = await planAmendmentChargeAdds(sb, o.docNo, COMPANY_ID, codesOf(o.lines));
    if (!again.ok || again.target?.id !== o.target.id) {
      throw new Error(`the Delivery Order is no longer ${o.target.do_number} (${again.ok ? again.target?.do_number ?? 'none' : again.body.error})`);
    }
    const doItemIds = await placeAmendmentChargeLines(sb, { companyId: COMPANY_ID, actor: ACTOR, soDocNo: o.docNo }, o.lines.map((l) => l.id), o.target);
    await syncSoDeliveredFromDo(sb, [o.docNo], null);
    if (gaps.length) throw new Error(`the shim cannot do ${gaps.join('; ')}; rolled back`);
    const [d] = await tx`
      SELECT d.local_total_sen::bigint AS total,
             (SELECT count(*)::int FROM scm.delivery_order_items x WHERE x.delivery_order_id = d.id) AS lines,
             (SELECT coalesce(sum(x.line_total_sen), 0)::bigint FROM scm.delivery_order_items x WHERE x.delivery_order_id = d.id) AS line_sum
        FROM scm.delivery_orders d WHERE d.id = ${o.target.id} AND d.company_id = ${COMPANY_ID}`;
    return { doItemIds, after: d, order: await orderState(tx, o.docNo) };
  };
  if (APPLY) return pg.begin(run);
  try {
    await pg.begin(async (tx) => { throw new PlanRollback(await run(tx)); });
  } catch (e) {
    if (e instanceof PlanRollback) return e.result;
    throw e;
  }
  throw new Error('plan transaction was not rolled back');
}

const placed = [];
let failed = 0;
for (const o of orders) {
  try {
    const r = await placeOne(o);
    placed.push(o);
    console.log(`  ${APPLY ? 'placed' : 'would place'} ${r.doItemIds.length} line(s) on ${o.target.do_number}: it then has ${r.after.lines} line(s), total ${money(r.after.total)}, lines adding up to ${money(r.after.line_sum)}`);
    console.log(`    ${o.docNo}: status ${o.before.status} -> ${r.order.status}, live invoices ${o.before.invoices} -> ${r.order.invoices}`);
  } catch (e) {
    failed += 1;
    console.log(`  FAILED ${o.docNo}: ${e.message}`);
  }
}
await pg.end({ timeout: 5 });
if (!APPLY) {
  console.log(`PLAN ONLY: nothing written. Apply with MODE=apply PLAN_ID=${id} CONFIRM="${PHRASE}".`);
  process.exit(failed ? 1 : 0);
}

// ── Verify on a fresh connection ─────────────────────────────────────────────
const check = connect();
let bad = 0;
try {
  for (const o of placed) {
    for (const l of o.lines) {
      const rows = await check`
        SELECT d.id::text AS do_id, d.do_number, di.qty, di.unit_price_sen, di.discount_sen
          FROM scm.delivery_order_items di
          JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
         WHERE d.company_id = ${COMPANY_ID} AND upper(d.status::text) <> 'CANCELLED' AND di.so_item_id::text = ${l.id}`;
      const [so] = await check`
        SELECT qty, unit_price_sen, discount_sen FROM scm.mfg_sales_order_items
         WHERE company_id = ${COMPANY_ID} AND id::text = ${l.id}`;
      const r = rows[0];
      const ok = rows.length === 1 && !!so && r.do_id === o.target.id
        && Number(r.qty) === Number(so.qty)
        && Number(r.unit_price_sen) === Number(so.unit_price_sen)
        && Number(r.discount_sen ?? 0) === Number(so.discount_sen ?? 0);
      if (!ok) bad += 1;
      console.log(`  ${ok ? 'OK ' : 'BAD'} ${o.docNo} ${l.item_code}: ${rows.length} live DO line(s)${r ? ` on ${r.do_number}` : ''}`);
    }
    const [d] = await check`
      SELECT d.local_total_sen::bigint AS total,
             (SELECT coalesce(sum(x.line_total_sen), 0)::bigint FROM scm.delivery_order_items x WHERE x.delivery_order_id = d.id) AS line_sum
        FROM scm.delivery_orders d WHERE d.id = ${o.target.id} AND d.company_id = ${COMPANY_ID}`;
    const adds = !!d && Number(d.total) === Number(d.line_sum);
    if (!adds) bad += 1;
    console.log(`  ${adds ? 'OK ' : 'BAD'} ${o.target.do_number}: its total is the sum of its lines`);
  }
} finally {
  await check.end({ timeout: 5 });
}
process.exit(bad || failed ? 1 : 0);
