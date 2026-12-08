// census-adjustment-po-binding — READ-ONLY. Owner decision 2026-12-08 (option A):
// a stock adjustment increase whose batch is a real company-1 PO number is received
// against that PO line, up to its outstanding. Before that rule goes live this
// census answers: how many existing adjustment lines already carry a real PO number
// as batch, how many units, which PO lines they would credit, and which sales-order
// lines change cover.
//
// The engine (computeMrp over lib/pgrest-shim.mjs, behind a guard that refuses every
// write) runs twice: once with stock_adjustment_lines hidden (the rule before) and
// once as shipped. Every sales-order line whose stock cover differs is printed.
//
// Exit 0 for every answer; non-zero only when the database or the engine cannot run.
// RE-RUN: read-only and idempotent.
import postgres from "postgres";

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error("DATABASE_URL missing"); process.exit(2); }
const COMPANY = 1;
const SHOW = Number(process.env.SHOW || 60);
const GH = !!process.env.GITHUB_ACTIONS;
const notice = (m) => console.log(GH ? `::notice::${m}` : m);
const say = (m = "") => console.log(m);
const pad = (s, n) => String(s ?? "").slice(0, n).padEnd(n);
const sql = postgres(DSN, { ssl: "require", prepare: false, max: 1, idle_timeout: 20, connect_timeout: 60 });

function readOnlyGuard(shim, hideAdjustments) {
  const WRITES = new Set(["update", "insert", "upsert", "delete", "rpc"]);
  return new Proxy(shim, {
    get(target, prop, recv) {
      if (prop === "rpc") return () => { throw new Error("read-only check: rpc refused"); };
      if (prop !== "from") return Reflect.get(target, prop, recv);
      return (table) => {
        const raw = target.from(table);
        const b = hideAdjustments && table === "stock_adjustment_lines" ? raw.eq("company_id", -1) : raw;
        return new Proxy(b, {
          get(bt, p, r) {
            if (WRITES.has(String(p))) return () => { throw new Error(`read-only check: ${String(p)} on ${table} refused`); };
            return Reflect.get(bt, p, r);
          },
        });
      };
    },
  });
}

try { await sql`SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY`; } catch { /* SELECT only */ }
notice(`=== adjustment PO binding census — READ-ONLY · company ${COMPANY} ===`);

const saLines = await sql`
  SELECT a.adjustment_no, l.line_no, l.item_code, l.variant_key, l.batch_no, l.qty,
         p.po_number, p.status::text AS po_status
    FROM scm.stock_adjustment_lines l
    JOIN scm.stock_adjustments a ON a.id = l.stock_adjustment_id
    LEFT JOIN scm.purchase_orders p ON p.company_id = ${COMPANY} AND p.po_number = btrim(l.batch_no)
   WHERE l.company_id = ${COMPANY} AND l.qty > 0 AND l.batch_no ILIKE '%PO-%'
   ORDER BY a.adjustment_no, l.line_no`;
const real = saLines.filter((r) => r.po_number);
const label = saLines.filter((r) => !r.po_number);
const units = (rows) => rows.reduce((s, r) => s + Number(r.qty), 0);
notice(`1. increase lines with a PO-like batch: ${saLines.length} (${units(saLines)} units)`);
notice(`   real company-${COMPANY} PO number: ${real.length} lines · ${units(real)} units · ${new Set(real.map((r) => r.adjustment_no)).size} adjustments · ${new Set(real.map((r) => r.po_number)).size} POs`);
notice(`   free label (no such PO, binds nothing): ${label.length} lines · ${units(label)} units`);
for (const r of real.slice(0, SHOW)) say(`   ${pad(r.adjustment_no, 16)} ln ${pad(r.line_no, 3)} ${pad(r.item_code, 18)} ${pad(r.variant_key, 40)} +${pad(r.qty, 4)} batch ${pad(r.po_number, 16)} PO ${r.po_status}`);
for (const r of label.slice(0, 20)) say(`   label ${pad(r.adjustment_no, 16)} ln ${pad(r.line_no, 3)} ${pad(r.item_code, 18)} +${r.qty} batch ${r.batch_no}`);

const { computeMrp } = await import("../src/scm/routes/mrp.ts");
const { pgrestShim } = await import("./lib/pgrest-shim.mjs");
const { loadAdjustmentPoCredits } = await import("../src/scm/lib/adjustment-po-receipts.ts");

const shim = pgrestShim(sql, "scm");
let credits;
try { credits = await loadAdjustmentPoCredits(readOnlyGuard(shim, false), 1); }
catch (e) { notice(`CREDIT LOAD FAILED — ${e.message}`); process.exit(1); }
const creditIds = [...credits.byPoItem.keys()];
const poRows = creditIds.length === 0 ? [] : await sql`
  SELECT it.id::text AS id, p.po_number, p.status::text AS st, it.line_no, it.item_code, it.qty, coalesce(it.received_qty, 0) AS rcv,
         it.so_item_id::text AS so_item_id, s.doc_no AS so_doc, s.line_no AS so_line
    FROM scm.purchase_order_items it JOIN scm.purchase_orders p ON p.id = it.purchase_order_id
    LEFT JOIN scm.mfg_sales_order_items s ON s.id = it.so_item_id
   WHERE p.company_id = ${COMPANY} AND it.id::text = ANY(${creditIds})
   ORDER BY p.po_number, it.line_no`;
notice(`2. PO lines that would be credited: ${poRows.length} · units credited ${[...credits.byPoItem.values()].reduce((s, v) => s + v, 0)} · excess left as free stock ${credits.excess.reduce((s, e) => s + e.qty, 0)}`);
for (const r of poRows) say(`   ${pad(r.po_number, 16)} ln ${pad(r.line_no, 3)} ${pad(r.st, 12)} ${pad(r.item_code, 18)} qty ${pad(r.qty, 3)} recv ${pad(r.rcv, 3)} +credit ${pad(credits.byPoItem.get(r.id), 3)} SO ${r.so_doc ? `${r.so_doc} ln ${r.so_line}` : "none (stock PO)"}`);
for (const e of credits.excess) say(`   excess ${pad(e.poNumber, 16)} ${pad(e.itemCode, 18)} ${pad(e.variantKey, 40)} ${e.qty}`);

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const run = async (hide) => {
  const s = pgrestShim(sql, "scm");
  const mrp = await computeMrp(readOnlyGuard(s, hide), {
    catFilter: null, whFilter: null, includeUndated: true, companyId: COMPANY,
    leadBuffers: { supplierBufferDays: {}, seasonBufferDays: {} },
  });
  if (s.__gaps?.length) throw new Error(`shim gaps: ${s.__gaps.join(" | ")}`);
  const m = new Map();
  for (const sku of mrp.skus) for (const l of sku.lines) m.set(l.soItemId, { stock: num(l.stockQty), short: num(l.shortageQty), raw: JSON.stringify([l.stockQty, l.shortageQty]), source: l.source, po: l.poNumber });
  for (const x of mrp.sofaSets) m.set(x.soItemId, { stock: num(x.stockQty), short: num(x.shortageQty), raw: JSON.stringify([x.stockQty, x.shortageQty]), source: x.shortageQty > 0 ? "shortage" : "stock", po: x.poNumber });
  return m;
};
let before, after;
const t0 = Date.now();
try { before = await run(true); after = await run(false); }
catch (e) { notice(`ENGINE DID NOT RUN — ${e.message}`); process.exit(1); }
notice(`engine ran twice in ${Math.round((Date.now() - t0) / 1000)}s`);

const changed = [];
for (const [id, a] of after) {
  const b = before.get(id) ?? { stock: 0, short: 0, source: "none", po: null, raw: "absent" };
  if (a.raw !== b.raw || a.po !== b.po) changed.push({ id, a, b });
}
for (const [id, b] of before) if (!after.has(id)) changed.push({ id, a: { stock: 0, short: 0, source: "none", po: null, raw: "absent" }, b });
const meta = changed.length === 0 ? [] : await sql`
  SELECT i.id::text AS id, i.doc_no, i.line_no, i.item_code, i.qty, i.stock_status::text AS stored
    FROM scm.mfg_sales_order_items i JOIN scm.mfg_sales_orders h ON h.doc_no = i.doc_no
   WHERE h.company_id = ${COMPANY} AND i.id::text = ANY(${changed.map((c) => c.id)})`;
const byId = new Map(meta.map((m) => [m.id, m]));
const gain = changed.filter((c) => c.a.stock > c.b.stock);
const lose = changed.filter((c) => c.a.stock < c.b.stock);
const toReady = changed.filter((c) => c.b.short > 0 && c.a.short === 0);
const fromReady = changed.filter((c) => c.b.short === 0 && c.a.short > 0);
notice(`3. sales-order lines whose cover changes: ${changed.length} · more stock ${gain.length} · less stock ${lose.length} · short -> fully covered ${toReady.length} · fully covered -> short ${fromReady.length}`);
for (const c of changed.slice(0, SHOW)) {
  const m = byId.get(c.id) ?? {};
  say(`   ${pad(m.doc_no, 14)} ln ${pad(m.line_no, 3)} ${pad(m.item_code, 18)} qty ${pad(m.qty, 3)} stored ${pad(m.stored, 10)} stock ${c.b.stock}->${c.a.stock} short ${c.b.short}->${c.a.short} (${c.b.source}->${c.a.source}) po ${c.b.po ?? '-'}->${c.a.po ?? '-'} raw ${c.b.raw}->${c.a.raw}`);
}

notice("READ-ONLY — nothing was written.");
await sql.end();
