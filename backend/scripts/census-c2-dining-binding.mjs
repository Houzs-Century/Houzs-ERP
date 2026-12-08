// census-c2-dining-binding — READ-ONLY. Owner decision 2026-12-08 (option A):
// company 2 (2990) DINING lines bind SO -> PO like Houzs. Before that rule ships
// this census answers, on production data: which lines change status, in the
// stored allocator and in MRP, and that Houzs and 2990 non-dining do not move.
//
// The real engines (recomputeSoStockAllocation, computeMrp) run over
// lib/pgrest-shim.mjs behind a proxy that NEVER writes: every update / insert /
// upsert / delete is captured in memory instead (the allocator's lock claim is
// answered as claimed, so a production recompute is never blocked). Each runs
// twice:
//   before — 2990 dining SO lines and the PO lines linked to them read as
//            `bedframe`, which runs exactly the rule 2990 dining had until now
//            (2990's bound groups share one pooled code path);
//   after  — as shipped.
// Houzs is compared after-vs-stored (the rewrite never touches company 1).
//
// Prints doc numbers, item codes and quantities only (no money, no customers).
// Exit 0 for every answer; non-zero only when the database or an engine cannot run.
// RE-RUN: read-only and idempotent.
import postgres from "postgres";
import { SO_TERMINAL_STATES } from "./lib/so-terminal-states.mjs";

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error("DATABASE_URL missing"); process.exit(2); }
const SHOW = Number(process.env.SHOW || 80);
const GH = !!process.env.GITHUB_ACTIONS;
const notice = (m) => console.log(GH ? `::notice::${m}` : m);
const say = (m = "") => console.log(m);
const pad = (s, n) => String(s ?? "").slice(0, n).padEnd(n);
const sql = postgres(DSN, { ssl: "require", prepare: false, max: 1, idle_timeout: 20, connect_timeout: 60 });

try { await sql`SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY`; } catch { /* SELECT only */ }
notice("=== 2990 dining SO -> PO binding census — READ-ONLY ===");

const c2Dining = await sql`
  SELECT i.id::text AS id, i.doc_no, i.item_code, i.qty, i.stock_status::text AS stored, i.item_group
    FROM scm.mfg_sales_order_items i JOIN scm.mfg_sales_orders h ON h.doc_no = i.doc_no
   WHERE h.company_id = 2 AND lower(coalesce(i.item_group::text, '')) = 'dining' AND i.cancelled = false
     AND NOT (h.status::text = ANY(${SO_TERMINAL_STATES}))`;
const groups = await sql`
  SELECT coalesce(i.item_group::text, '(none)') AS g, count(*)::int AS n
    FROM scm.mfg_sales_order_items i JOIN scm.mfg_sales_orders h ON h.doc_no = i.doc_no
    JOIN scm.mfg_products p ON p.code = i.item_code AND p.company_id = 2
   WHERE h.company_id = 2 AND upper(coalesce(p.category::text, '')) = 'DINING' AND i.cancelled = false
     AND NOT (h.status::text = ANY(${SO_TERMINAL_STATES}))
   GROUP BY 1 ORDER BY 2 DESC`;
notice(`1. open 2990 lines with item_group 'dining': ${c2Dining.length}; open lines on a DINING SKU by item_group: ${groups.map((g) => `${g.g}=${g.n}`).join(", ") || "none"}`);
const diningIds = new Set(c2Dining.map((r) => r.id));

function guard(shim, before, writes) {
  const WRITE = new Set(["update", "insert", "upsert", "delete"]);
  const rewrite = (table, rows) => {
    if (!before || !Array.isArray(rows)) return rows;
    for (const r of rows) {
      if (!r || typeof r !== "object") continue;
      const own = table === "mfg_sales_order_items" ? diningIds.has(String(r.id))
        : table === "purchase_order_items" ? diningIds.has(String(r.so_item_id ?? ""))
          : false;
      if (own && String(r.item_group ?? "").toLowerCase() === "dining") r.item_group = "bedframe";
    }
    return rows;
  };
  const sink = (table, mode, payload) => {
    const rec = { table, mode, payload, calls: [] };
    writes.push(rec);
    const lockRow = table === "stock_allocation_recompute_lock" ? { lock_key: "GLOBAL" } : null;
    let single = false;
    const p = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          const data = single ? lockRow : (lockRow ? [lockRow] : []);
          return (res, rej) => Promise.resolve({ data, error: null }).then(res, rej);
        }
        return (...args) => {
          if (prop === "maybeSingle" || prop === "single") single = true;
          rec.calls.push([String(prop), args]);
          return p;
        };
      },
    });
    return p;
  };
  return new Proxy(shim, {
    get(target, prop, recv) {
      if (prop === "rpc") return () => { throw new Error("read-only census: rpc refused"); };
      if (prop !== "from") return Reflect.get(target, prop, recv);
      return (table) => {
        const b = target.from(table);
        const wrap = (bt) => new Proxy(bt, {
          get(o, p, r) {
            if (WRITE.has(String(p))) return (payload) => sink(table, String(p), payload);
            if (p === "then") {
              return (res, rej) => o.then((v) => (v && v.data ? { ...v, data: Array.isArray(v.data) ? rewrite(table, v.data) : (rewrite(table, [v.data]) || [])[0] } : v)).then(res, rej);
            }
            const val = Reflect.get(o, p, r);
            if (typeof val !== "function") return val;
            return (...args) => {
              const out = val.apply(o, args);
              return out === o || (out && typeof out === "object" && "then" in out) ? wrap(out) : out;
            };
          },
        });
        return wrap(b);
      };
    },
  });
}

const { pgrestShim } = await import("./lib/pgrest-shim.mjs");
const { recomputeSoStockAllocation } = await import("../src/scm/lib/so-stock-allocation.ts");
const { computeMrp } = await import("../src/scm/routes/mrp.ts");

const allocate = async (before) => {
  const shim = pgrestShim(sql, "scm");
  const writes = [];
  const res = await recomputeSoStockAllocation(guard(shim, before, writes));
  if (shim.__gaps?.length) throw new Error(`shim gaps: ${shim.__gaps.join(" | ")}`);
  if (!res.ok) throw new Error(`allocator did not finish: ${res.reason ?? "unknown"}`);
  const status = new Map();
  for (const w of writes) {
    if (w.table !== "mfg_sales_order_items" || w.mode !== "update" || !w.payload?.stock_status) continue;
    const ids = w.calls.find(([m, a]) => m === "in" && a[0] === "id")?.[1]?.[1] ?? [];
    for (const id of ids) status.set(String(id), { status: w.payload.stock_status, ready: Number(w.payload.stock_qty_ready ?? 0) });
  }
  return status;
};

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const plan = async (companyId, before) => {
  const shim = pgrestShim(sql, "scm");
  const mrp = await computeMrp(guard(shim, before, []), {
    catFilter: null, whFilter: null, includeUndated: true, companyId,
    leadBuffers: { supplierBufferDays: {}, seasonBufferDays: {} },
  });
  if (shim.__gaps?.length) throw new Error(`shim gaps: ${shim.__gaps.join(" | ")}`);
  const m = new Map();
  for (const sku of mrp.skus) for (const l of sku.lines) m.set(l.soItemId, { short: num(l.shortageQty), po: l.poNumber ?? null, code: sku.itemCode });
  for (const x of mrp.sofaSets) m.set(x.soItemId, { short: num(x.shortageQty), po: x.poNumber ?? null, code: x.itemCode });
  return m;
};

const t0 = Date.now();
let allocBefore, allocAfter, mrpBefore, mrpAfter;
try {
  allocBefore = await allocate(true);
  allocAfter = await allocate(false);
  mrpBefore = await plan(2, true);
  mrpAfter = await plan(2, false);
} catch (e) { notice(`ENGINE DID NOT RUN — ${e.message}`); await sql.end(); process.exit(1); }
notice(`engines ran (allocator x2, 2990 MRP x2) in ${Math.round((Date.now() - t0) / 1000)}s`);

const lines = await sql`
  SELECT i.id::text AS id, i.doc_no, i.item_code, i.qty, lower(coalesce(i.item_group::text, '')) AS g,
         i.stock_status::text AS stored, h.company_id::int AS company_id
    FROM scm.mfg_sales_order_items i JOIN scm.mfg_sales_orders h ON h.doc_no = i.doc_no
   WHERE i.cancelled = false AND NOT (h.status::text = ANY(${SO_TERMINAL_STATES}))`;
const ownPo = await sql`
  SELECT it.so_item_id::text AS so_item_id, string_agg(DISTINCT p.po_number, ',') AS pos
    FROM scm.purchase_order_items it JOIN scm.purchase_orders p ON p.id = it.purchase_order_id
   WHERE it.so_item_id IS NOT NULL AND p.status::text NOT IN ('CANCELLED', 'DRAFT') AND p.company_id = 2
   GROUP BY 1`;
const poOf = new Map(ownPo.map((r) => [r.so_item_id, r.pos]));
const finalOf = (m, l) => m.get(l.id)?.status ?? l.stored;
const isReady = (s) => s === "READY";

const sections = [
  ["Houzs (company 1), after vs stored", lines.filter((l) => Number(l.company_id) === 1), (l) => l.stored, (l) => finalOf(allocAfter, l)],
  ["2990 non-dining, before vs after", lines.filter((l) => Number(l.company_id) === 2 && !diningIds.has(l.id)), (l) => finalOf(allocBefore, l), (l) => finalOf(allocAfter, l)],
  ["2990 dining, before vs after", lines.filter((l) => diningIds.has(l.id)), (l) => finalOf(allocBefore, l), (l) => finalOf(allocAfter, l)],
];
let n = 2;
for (const [title, set, b, a] of sections) {
  const changed = set.filter((l) => b(l) !== a(l));
  const toReady = changed.filter((l) => !isReady(b(l)) && isReady(a(l)));
  const fromReady = changed.filter((l) => isReady(b(l)) && !isReady(a(l)));
  notice(`${n++}. allocator · ${title}: ${changed.length} / ${set.length} lines change · not-ready -> READY ${toReady.length} · READY -> not-ready ${fromReady.length}`);
  for (const l of changed.slice(0, SHOW)) say(`   ${pad(l.doc_no, 18)} ${pad(l.item_code, 26)} qty ${pad(l.qty, 3)} ${pad(b(l), 8)} -> ${pad(a(l), 8)} own PO ${poOf.get(l.id) ?? "-"}`);
}

const c2Lines = lines.filter((l) => Number(l.company_id) === 2);
for (const [title, set] of [["2990 non-dining", c2Lines.filter((l) => !diningIds.has(l.id))], ["2990 dining", c2Lines.filter((l) => diningIds.has(l.id))]]) {
  const rows = set.filter((l) => mrpBefore.has(l.id) || mrpAfter.has(l.id));
  const changed = rows.filter((l) => {
    const b = mrpBefore.get(l.id); const a = mrpAfter.get(l.id);
    return (b?.short ?? 0) !== (a?.short ?? 0) || (b?.po ?? null) !== (a?.po ?? null);
  });
  const shortToCovered = changed.filter((l) => (mrpBefore.get(l.id)?.short ?? 0) > 0 && (mrpAfter.get(l.id)?.short ?? 0) === 0);
  const coveredToShort = changed.filter((l) => (mrpBefore.get(l.id)?.short ?? 0) === 0 && (mrpAfter.get(l.id)?.short ?? 0) > 0);
  const sum = (m) => rows.reduce((s, l) => s + (m.get(l.id)?.short ?? 0), 0);
  notice(`${n++}. MRP · ${title}: ${changed.length} / ${rows.length} planned lines change · short -> covered ${shortToCovered.length} · covered -> short ${coveredToShort.length} · units short ${sum(mrpBefore)} -> ${sum(mrpAfter)}`);
  for (const l of changed.slice(0, SHOW)) {
    const b = mrpBefore.get(l.id); const a = mrpAfter.get(l.id);
    say(`   ${pad(l.doc_no, 18)} ${pad(l.item_code, 26)} qty ${pad(l.qty, 3)} short ${b?.short ?? 0} -> ${a?.short ?? 0}  cover PO ${b?.po ?? "-"} -> ${a?.po ?? "-"}  own PO ${poOf.get(l.id) ?? "-"}`);
  }
}
const stillShort = c2Lines.filter((l) => diningIds.has(l.id) && (mrpAfter.get(l.id)?.short ?? 0) > 0);
notice(`${n++}. after: 2990 dining lines MRP still calls short (need a real PO): ${stillShort.length}`);
for (const l of stillShort.slice(0, SHOW)) say(`   ${pad(l.doc_no, 18)} ${pad(l.item_code, 26)} qty ${pad(l.qty, 3)} short ${mrpAfter.get(l.id).short}  own PO ${poOf.get(l.id) ?? "-"}`);

notice("READ-ONLY — nothing was written.");
await sql.end();
