// Read-only census for the stock-allocator rulings of 2026-12-02, run in
// three versions over the same data:
//   pre-#6228  the code before #6228, restated;
//   #6228      1A (Houzs sofa sets bind as a set) plus 3A (2990 linked lines
//              on goods on hand, own PO batch first; no 2990 sofa receipt
//              fallback), restated;
//   this PR    1A kept; 2990 back to its pre-#6228 rule (owner: "2990 rules
//              stay as they were"): a linked line is lit by its PO received
//              qty and a 2990 sofa set falls back to received qty per line.
// Each report lists the lines whose status or ready qty differs between two
// versions. Company 2 must show no change pre-#6228 -> this PR; company 1 must
// show no change #6228 -> this PR. The stored status is shown beside each line.
//
// Strictly read-only: SELECTs only, no transaction. Exits 0 for every real
// answer; only an unreachable database or a query error exits non-zero. No
// money is read or printed.
//
// Run: Actions -> "Run a backend script on production", script
// census-sofa-set-and-2990-pool.mjs, mode plan. Optional env: LIMIT=200.
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { freeBatchKey, heldQtyOf, linkedPoUnits } from "../src/scm/lib/hard-bound-batch-binding.ts";
import { bindHouzsSofaSets } from "../src/scm/lib/houzs-sofa-set-binding.ts";
import { findCoveringBatch, claimSofaBatch, sofaStockKey } from "../src/scm/lib/sofa-set-coverage.ts";
import { isHardBoundLine, HARD_BOUND_COMPANY_ID } from "../src/scm/lib/so-stock-allocation.ts";
import { resolveLineWarehouseId } from "../src/scm/lib/so-warehouse.ts";
import { isNonSellingWarehouseType } from "../src/scm/lib/non-selling-warehouse.ts";
import { canonicalVariantKey, computeVariantKey } from "../src/scm/shared/variant-key.ts";
import { effectiveSoDelivery } from "../src/scm/shared/effective-delivery.ts";
import { doCountsAsDelivered } from "../src/scm/shared/do-shipped-states.ts";
import { SO_TERMINAL_STATES } from "../src/scm/shared/so-terminal-states.ts";
import { isServiceLine } from "../src/scm/shared/service-sku.ts";
import { sofaSetKey } from "../src/scm/shared/sofa-set-identity.ts";

function resolveUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    return readFileSync(".dev.vars", "utf8").match(/DATABASE_URL="([^"]+)"/)?.[1];
  } catch {
    return undefined;
  }
}

const url = resolveUrl();
if (!url) {
  console.error("DATABASE_URL not set (env var or .dev.vars). Aborting.");
  process.exit(1);
}
const LIMIT = Math.max(1, Number(process.env.LIMIT ?? 200) || 200);
const notice = (msg) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${msg}` : msg);
const out = (msg) => console.log(msg);
const pg = postgres(url, { ssl: "require", prepare: false, max: 1 });
const CO = HARD_BOUND_COMPANY_ID;
const FAR = "9999-12-31";
const isOwnBatchPo = (status, receivedQty) => !["CANCELLED", "DRAFT"].includes(String(status ?? "").toUpperCase()) && Number(receivedQty ?? 0) > 0;
const ownBatchClaims = (claimLines, lots) => {
  const byCanon = new Map();
  for (const [k, qty] of lots.remaining) {
    const parts = k.split("|");
    const ck = sofaStockKey(parts[0], parts[1], parts[2], canonicalVariantKey(parts.slice(3).join("|")));
    byCanon.set(ck, (byCanon.get(ck) ?? 0) + Math.max(0, qty));
  }
  const res = new Map();
  const sorted = [...claimLines].sort((a, b) => (a.deliveryDate || FAR).localeCompare(b.deliveryDate || FAR) || a.docNo.localeCompare(b.docNo) || String(a.id).localeCompare(String(b.id)));
  for (const l of sorted) {
    if (!l.warehouseId || !(l.need > 0)) continue;
    let got = 0;
    for (const b of [...new Set(l.ownBatches)].sort()) {
      if (got >= l.need) break;
      const k = sofaStockKey(l.warehouseId, b, l.itemCode, canonicalVariantKey(l.variantKey));
      const have = byCanon.get(k) ?? 0;
      const take = Math.min(have, l.need - got);
      if (take <= 0) continue;
      byCanon.set(k, have - take);
      got += take;
    }
    if (got > 0) res.set(l.id, got);
  }
  return res;
};
const iso = (v) => (v instanceof Date ? v.toISOString() : String(v ?? ""));
const dateOnly = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ?? null);

try {
  const terminal = [...SO_TERMINAL_STATES];
  const lines = await pg`
    SELECT i.id, i.doc_no, i.item_code, i.item_group, i.variants, i.qty, i.warehouse_id, i.company_id,
           i.stock_status, i.stock_qty_ready, i.allocated_batch_no,
           s.sales_location, s.customer_state, s.customer_delivery_date, s.amended_delivery_date,
           s.processing_date, s.on_hold, s.created_at AS so_created_at
    FROM scm.mfg_sales_order_items i
    JOIN scm.mfg_sales_orders s ON s.doc_no = i.doc_no AND s.company_id = i.company_id
    WHERE i.cancelled = false AND s.status <> ALL(${terminal})`;
  const delivered = await pg`
    SELECT di.so_item_id, di.qty, d.status
    FROM scm.delivery_order_items di
    JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
    WHERE di.so_item_id IS NOT NULL`;
  const products = await pg`SELECT code, category FROM scm.mfg_products`;
  const warehouses = await pg`SELECT id, code, name, type, company_id FROM scm.warehouses`;
  const stateMappings = await pg`SELECT state, warehouse_id, company_id FROM scm.state_warehouse_mappings`;
  const balances = await pg`SELECT warehouse_id, item_code, variant_key, qty, company_id FROM scm.inventory_balances WHERE company_id <> ${CO}`;
  const batchedLots = await pg`
    SELECT warehouse_id, item_code, variant_key, batch_no, qty_remaining, received_at
    FROM scm.v_inventory_lots_open WHERE batch_no IS NOT NULL AND qty_remaining > 0`;
  const c2Receipts = await pg`
    SELECT pi.so_item_id, pi.received_qty, p.po_number, p.status
    FROM scm.purchase_order_items pi
    JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id
    WHERE pi.company_id <> ${CO} AND pi.so_item_id IS NOT NULL AND pi.received_qty > 0`;

  const c1Lots = await pg`
    SELECT warehouse_id, item_code, variant_key, batch_no, qty_remaining, received_at
    FROM scm.inventory_lots WHERE company_id = ${CO} AND qty_remaining > 0`;
  const c1BatchNos = [...new Set(c1Lots.map((l) => l.batch_no).filter(Boolean))];
  const c1PoLines = c1BatchNos.length === 0 ? [] : await pg`
    SELECT p.po_number, pi.id AS po_item_id, pi.item_code, pi.so_item_id, pi.received_qty,
           i.cancelled, s.status AS so_status
    FROM scm.purchase_order_items pi
    JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id
    LEFT JOIN scm.mfg_sales_order_items i ON i.id = pi.so_item_id AND i.company_id = pi.company_id
    LEFT JOIN scm.mfg_sales_orders s ON s.doc_no = i.doc_no AND s.company_id = i.company_id
    WHERE pi.company_id = ${CO} AND p.company_id = ${CO}
      AND pi.received_qty > 0 AND p.po_number = ANY(${c1BatchNos})`;
  const c1PoNumbers = c1BatchNos.length === 0 ? [] : await pg`
    SELECT po_number FROM scm.purchase_orders WHERE company_id = ${CO} AND po_number = ANY(${c1BatchNos})`;
  const DEAD = ["CANCELLED", "CLOSED"];
  const stockPoItemIds = c1PoLines.filter((r) => !r.so_item_id).map((r) => r.po_item_id);
  const liveSlices = stockPoItemIds.length === 0 ? [] : await pg`
    SELECT a.purchase_order_item_id
    FROM scm.purchase_order_item_allocations a
    LEFT JOIN scm.mfg_sales_order_items i ON i.id = a.so_item_id AND i.company_id = a.company_id
    LEFT JOIN scm.mfg_sales_orders s ON s.doc_no = i.doc_no AND s.company_id = i.company_id
    WHERE a.company_id = ${CO} AND a.so_item_id IS NOT NULL AND a.purchase_order_item_id = ANY(${stockPoItemIds})
      AND (i.id IS NULL OR (i.cancelled = false AND s.status <> ALL(${DEAD})))`;
  const linkedDirect = await pg`
    SELECT pi.id, pi.so_item_id, pi.qty, pi.received_qty, p.status
    FROM scm.purchase_order_items pi
    JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id
    WHERE pi.company_id = ${CO} AND p.company_id = ${CO} AND pi.so_item_id IS NOT NULL`;
  const linkedSlices = await pg`
    SELECT a.purchase_order_item_id, a.so_item_id, a.qty AS slice_qty, pi.qty, pi.received_qty, p.status
    FROM scm.purchase_order_item_allocations a
    JOIN scm.purchase_order_items pi ON pi.id = a.purchase_order_item_id
    JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id
    WHERE a.company_id = ${CO} AND a.so_item_id IS NOT NULL`;
  const allSliced = new Set((await pg`
    SELECT DISTINCT purchase_order_item_id FROM scm.purchase_order_item_allocations WHERE company_id = ${CO}`).map((r) => r.purchase_order_item_id));

  const whById = new Map(warehouses.map((w) => [w.id, w]));
  const selling = (wh) => wh != null && !isNonSellingWarehouseType(whById.get(wh)?.type ?? null);
  const mastersOf = (cid) => ({
    warehouses: warehouses.filter((w) => Number(w.company_id ?? 0) === cid),
    stateMappings: stateMappings.filter((m) => Number(m.company_id ?? 0) === cid),
  });
  const sofaCodes = new Set();
  const serviceCodes = new Set();
  for (const p of products) {
    const c = String(p.category ?? "").toUpperCase();
    if (c === "SOFA") sofaCodes.add(p.code);
    else if (c === "SERVICE") serviceCodes.add(p.code);
  }
  const isSofa = (l) => sofaCodes.has(l.item_code) || String(l.item_group ?? "").toUpperCase().includes("SOFA");
  const deliveredBy = new Map();
  for (const d of delivered) {
    if (!doCountsAsDelivered(d.status)) continue;
    deliveredBy.set(d.so_item_id, (deliveredBy.get(d.so_item_id) ?? 0) + Number(d.qty ?? 0));
  }

  const recs = [];
  for (const l of lines) {
    if (isServiceLine({ itemGroup: l.item_group, itemCode: l.item_code, category: serviceCodes.has(l.item_code) ? "SERVICE" : null })) continue;
    const need = Number(l.qty ?? 0) - (deliveredBy.get(l.id) ?? 0);
    if (need <= 0) continue;
    const cid = Number(l.company_id ?? 0);
    const wh = resolveLineWarehouseId(l.warehouse_id, l, mastersOf(cid));
    const order = { customer_delivery_date: dateOnly(l.customer_delivery_date), amended_delivery_date: dateOnly(l.amended_delivery_date) };
    const vk = computeVariantKey(l.item_group ?? null, l.variants ?? null);
    recs.push({
      row: l, id: l.id, docNo: l.doc_no, cid, wh, need, vk, code: l.item_code, sofa: isSofa(l),
      group: String(l.item_group ?? "").toLowerCase(),
      delivery: effectiveSoDelivery(order) ?? null,
      createdAt: iso(l.so_created_at),
      gated: !l.processing_date || l.on_hold === true,
      sellingOk: selling(wh),
      current: String(l.stock_status ?? "").toUpperCase(),
      curReady: Number(l.stock_qty_ready ?? 0),
      curBatch: l.allocated_batch_no ?? null,
    });
  }
  const statusOf = (got, need) => (got >= need ? "READY" : got > 0 ? "PARTIAL" : "PENDING");

  // ---- 1A: company 1 sofa sets -------------------------------------------
  const ownBatches = new Map();
  const freeCap = new Map();
  const slicedLive = new Set(liveSlices.map((r) => r.purchase_order_item_id));
  const addTo = (m, k, q) => m.set(k, (m.get(k) ?? 0) + q);
  for (const r of c1PoLines) {
    const k = freeBatchKey(r.po_number, r.item_code);
    const q = Number(r.received_qty ?? 0);
    if (!r.so_item_id) { if (!slicedLive.has(r.po_item_id)) addTo(freeCap, k, q); continue; }
    if (r.cancelled === true || DEAD.includes(String(r.so_status ?? "").toUpperCase())) { addTo(freeCap, k, q); continue; }
    const own = ownBatches.get(r.so_item_id) ?? [];
    if (!own.includes(r.po_number)) own.push(r.po_number);
    ownBatches.set(r.so_item_id, own);
  }
  const poQtyBy = new Map();
  for (const r of linkedDirect) {
    if (allSliced.has(r.id)) continue;
    addTo(poQtyBy, r.so_item_id, linkedPoUnits(r.status, Number(r.qty ?? 0), Number(r.received_qty ?? 0)));
  }
  for (const r of linkedSlices) {
    addTo(poQtyBy, r.so_item_id, Math.min(Number(r.slice_qty ?? 0), linkedPoUnits(r.status, Number(r.qty ?? 0), Number(r.received_qty ?? 0))));
  }
  const c1SellingLots = c1Lots.filter((l) => selling(l.warehouse_id)).map((l) => ({
    warehouseId: l.warehouse_id, itemCode: l.item_code, variantKey: l.variant_key ?? "", batchNo: l.batch_no || null,
    qty: Number(l.qty_remaining ?? 0), receivedAt: iso(l.received_at),
  }));
  const loadStock = () => {
    const remaining = new Map();
    const receivedAt = new Map();
    const batches = new Set();
    for (const r of batchedLots) {
      const k = sofaStockKey(r.warehouse_id, r.batch_no, r.item_code, r.variant_key ?? "");
      remaining.set(k, (remaining.get(k) ?? 0) + Number(r.qty_remaining ?? 0));
      batches.add(r.batch_no);
      const ra = iso(r.received_at);
      const prev = receivedAt.get(r.batch_no);
      if (prev === undefined || (ra && ra < prev)) receivedAt.set(r.batch_no, ra);
    }
    return { remaining, receivedAt, batches };
  };

  const sets = new Map();
  for (const r of recs.filter((x) => x.sofa)) {
    const key = `${r.wh ?? "NOWH"}|${sofaSetKey(r.docNo, r.code)}`;
    sets.set(key, [...(sets.get(key) ?? []), r]);
  }
  const orderedSets = [...sets.entries()].sort(([, ga], [, gb]) => {
    const ad = ga[0].delivery || FAR; const bd = gb[0].delivery || FAR;
    if (ad !== bd) return ad.localeCompare(bd);
    return ga[0].docNo.localeCompare(gb[0].docNo);
  });
  const c2ReceivedBy = new Map();
  for (const r of c2Receipts) addTo(c2ReceivedBy, r.so_item_id, Number(r.received_qty ?? 0));

  const oldSofa = new Map();
  const newSofa = new Map();
  const restoredSofa = new Map();
  const whyBy = new Map();
  {
    const stock = loadStock();
    for (const [, g] of orderedSets) {
      if (g[0].gated || !g[0].sellingOk) { for (const s of g) oldSofa.set(s.id, 0); continue; }
      const req = g.map((s) => ({ itemCode: s.code, variantKey: s.vk, need: s.need }));
      const batch = findCoveringBatch(g[0].wh, req, stock);
      if (batch && g[0].wh) claimSofaBatch(g[0].wh, batch, req, stock);
      for (const s of g) {
        if (batch) { oldSofa.set(s.id, s.need); whyBy.set(s.id, `old: covering batch ${batch}`); continue; }
        let got = s.cid === CO ? 0 : (c2ReceivedBy.get(s.id) ?? 0);
        if (s.cid === CO) {
          for (const b of ownBatches.get(s.id) ?? []) {
            if (!g[0].wh || got >= s.need) break;
            const k = sofaStockKey(g[0].wh, b, s.code, s.vk);
            const have = stock.remaining.get(k) ?? 0;
            const take = Math.min(have, s.need - got);
            if (take <= 0) continue;
            stock.remaining.set(k, have - take);
            got += take;
          }
        }
        oldSofa.set(s.id, Math.min(got, s.need));
        if (got > 0) whyBy.set(s.id, s.cid === CO ? "old: own batch per line" : "old: PO received qty");
      }
    }
  }
  {
    const stock = loadStock();
    const c1Sets = orderedSets.filter(([, g]) => g[0].cid === CO && !g[0].gated && g[0].sellingOk);
    const binds = bindHouzsSofaSets({
      sets: c1Sets.map(([key, g]) => ({
        key, docNo: g[0].docNo, deliveryDate: g[0].delivery, warehouseId: g[0].wh,
        lines: g.map((s) => ({
          id: s.id, itemCode: s.code, variantKey: s.vk, need: s.need, ownBatches: ownBatches.get(s.id) ?? [],
          currentBatch: s.curBatch, heldQty: heldQtyOf(s.current, s.curReady),
          poQty: Math.max(0, (poQtyBy.get(s.id) ?? 0) - (deliveredBy.get(s.id) ?? 0)),
        })),
      })),
      lots: c1SellingLots, freeCap, poBatches: new Set(c1PoNumbers.map((r) => r.po_number)), freeNeedsDs: true,
    });
    for (const [, g] of orderedSets) {
      if (g[0].gated || !g[0].sellingOk) { for (const s of g) newSofa.set(s.id, 0); continue; }
      if (g[0].cid === CO) {
        for (const s of g) {
          const b = binds.get(s.id);
          newSofa.set(s.id, Math.min(b?.qtyReady ?? 0, s.need));
          const own = ownBatches.get(s.id) ?? [];
          const poq = Math.max(0, (poQtyBy.get(s.id) ?? 0) - (deliveredBy.get(s.id) ?? 0));
          whyBy.set(s.id, `${whyBy.get(s.id) ?? "old: nothing"}; new: ${b?.via ?? "none"} ${b?.batchNo ?? ""}; own batches [${own.join(" ")}], live PO units ${poq}`);
        }
        continue;
      }
      const req = g.map((s) => ({ itemCode: s.code, variantKey: s.vk, need: s.need }));
      const batch = findCoveringBatch(g[0].wh, req, stock);
      if (batch && g[0].wh) claimSofaBatch(g[0].wh, batch, req, stock);
      for (const s of g) newSofa.set(s.id, batch ? s.need : 0);
    }
    const stock2 = loadStock();
    for (const [, g] of orderedSets) {
      if (g[0].gated || !g[0].sellingOk) { for (const s of g) restoredSofa.set(s.id, 0); continue; }
      if (g[0].cid === CO) { for (const s of g) restoredSofa.set(s.id, Math.min(binds.get(s.id)?.qtyReady ?? 0, s.need)); continue; }
      const req = g.map((s) => ({ itemCode: s.code, variantKey: s.vk, need: s.need }));
      const batch = findCoveringBatch(g[0].wh, req, stock2);
      if (batch && g[0].wh) claimSofaBatch(g[0].wh, batch, req, stock2);
      for (const s of g) restoredSofa.set(s.id, batch ? s.need : Math.min(c2ReceivedBy.get(s.id) ?? 0, s.need));
    }
  }

  // ---- 3A: company 2 pooled walk (non-sofa) --------------------------------
  const c2Needs = recs.filter((r) => r.cid !== CO && !r.sofa).sort((a, b) => {
    const ad = a.delivery || FAR; const bd = b.delivery || FAR;
    if (ad !== bd) return ad.localeCompare(bd);
    if (a.docNo !== b.docNo) return a.docNo.localeCompare(b.docNo);
    return a.createdAt.localeCompare(b.createdAt) || String(a.id).localeCompare(String(b.id));
  });
  const bucketOf = (r) => `${r.wh ?? "NOWH"}::${r.code}::${canonicalVariantKey(r.vk)}`;
  const onHand = new Map();
  for (const b of balances) {
    if (!selling(b.warehouse_id)) continue;
    const k = `${b.warehouse_id}::${b.item_code}::${canonicalVariantKey(b.variant_key)}`;
    onHand.set(k, (onHand.get(k) ?? 0) + Number(b.qty ?? 0));
  }
  const walk = (mode) => {
    const remaining = new Map(onHand);
    const got = new Map();
    const pre = new Map();
    const bound = c2Needs.filter((n) => isHardBoundLine(n.group, n.code) && !n.gated && n.sellingOk);
    if (mode === "old") {
      for (const n of bound) {
        const rec = c2ReceivedBy.get(n.id) ?? 0;
        if (rec <= 0) continue;
        const fill = Math.min(rec, n.need);
        got.set(n.id, fill);
        let left = fill;
        for (const key of [bucketOf(n), `${n.wh ?? "NOWH"}::${n.code}::`]) {
          if (left <= 0) break;
          const have = remaining.get(key) ?? 0;
          if (have <= 0) continue;
          const take = Math.min(have, left);
          remaining.set(key, have - take);
          left -= take;
        }
      }
    } else {
      const ownPos = new Map();
      for (const r of c2Receipts) {
        if (!isOwnBatchPo(r.status, r.received_qty)) continue;
        ownPos.set(r.so_item_id, [...new Set([...(ownPos.get(r.so_item_id) ?? []), r.po_number])]);
      }
      const owners = bound.filter((n) => ownPos.has(n.id));
      const claims = ownBatchClaims(owners.map((n) => ({
        id: n.id, docNo: n.docNo, deliveryDate: n.delivery, warehouseId: n.wh, itemCode: n.code, variantKey: n.vk, need: n.need,
        ownBatches: ownPos.get(n.id) ?? [],
      })), loadStock());
      for (const n of owners) {
        const avail = remaining.get(bucketOf(n)) ?? 0;
        const take = Math.min(claims.get(n.id) ?? 0, n.need, avail);
        if (take <= 0) continue;
        remaining.set(bucketOf(n), avail - take);
        pre.set(n.id, take);
      }
    }
    for (const n of c2Needs) {
      if (got.has(n.id) || n.gated || !n.sellingOk) continue;
      const p = pre.get(n.id) ?? 0;
      const keep = Math.min(heldQtyOf(n.current, n.curReady), n.need) - p;
      const avail = remaining.get(bucketOf(n)) ?? 0;
      const take = Math.min(keep, avail);
      if (take <= 0) continue;
      remaining.set(bucketOf(n), avail - take);
      pre.set(n.id, p + take);
    }
    for (const n of c2Needs) {
      if (got.has(n.id)) continue;
      if (n.gated || !n.sellingOk) { got.set(n.id, 0); continue; }
      const p = pre.get(n.id) ?? 0;
      const avail = remaining.get(bucketOf(n)) ?? 0;
      const take = Math.max(0, Math.min(avail, n.need - p));
      if (take > 0) remaining.set(bucketOf(n), avail - take);
      got.set(n.id, p + take);
    }
    return got;
  };
  const oldC2 = walk("old");
  const newC2 = walk("new");

  // ---- report ---------------------------------------------------------------
  const report = (title, population, oldGot, newGot) => {
    const changes = [];
    for (const r of population) {
      const o = Math.min(oldGot.get(r.id) ?? 0, r.need);
      const n = Math.min(newGot.get(r.id) ?? 0, r.need);
      if (o === n) continue;
      changes.push({ r, o, n, from: statusOf(o, r.need), to: statusOf(n, r.need) });
    }
    const drops = changes.filter((c) => c.from === "READY" && c.to !== "READY");
    const storedDrops = drops.filter((c) => c.r.current === "READY");
    const gains = changes.filter((c) => c.to === "READY" && c.from !== "READY");
    const byMove = new Map();
    for (const c of changes) byMove.set(`${c.from} -> ${c.to}`, (byMove.get(`${c.from} -> ${c.to}`) ?? 0) + 1);
    notice(`${title}: ${population.length} live line(s); ${changes.length} change ready qty; ${drops.length} go from READY to not READY (${storedDrops.length} of them READY as stored now); ${gains.length} become READY.`);
    for (const [m, k] of [...byMove].sort((a, b) => b[1] - a[1])) out(`  ${String(k).padStart(5)}  ${m}`);
    out("");
    out("doc_no | item_code | variant | warehouse | qty | stored status / batch | old -> new status (ready qty) | why");
    const sorted = [...changes].sort((a, b) => (a.to === "READY" ? 1 : 0) - (b.to === "READY" ? 1 : 0) || a.r.docNo.localeCompare(b.r.docNo));
    for (const c of sorted.slice(0, LIMIT)) {
      const wh = whById.get(c.r.wh)?.code ?? c.r.wh ?? "-";
      out(`${c.r.docNo} | ${c.r.code} | ${c.r.vk || "-"} | ${wh} | ${c.r.need} | ${c.r.current} / ${c.r.curBatch ?? "-"} | ${c.from} -> ${c.to} (${c.o} -> ${c.n}) | ${whyBy.get(c.r.id) ?? "-"}`);
    }
    if (sorted.length > LIMIT) out(`... ${sorted.length - LIMIT} more (raise LIMIT to list them)`);
    out("");
  };
  const restoredC2 = walk("old");
  const c1Sofa = recs.filter((r) => r.sofa && r.cid === CO);
  const c2Sofa = recs.filter((r) => r.sofa && r.cid !== CO);
  report(`company ${CO} sofa sets, pre-#6228 -> #6228`, c1Sofa, oldSofa, newSofa);
  report(`company ${CO} sofa sets, pre-#6228 -> this PR`, c1Sofa, oldSofa, restoredSofa);
  report(`company ${CO} sofa sets, #6228 -> this PR (must be 0)`, c1Sofa, newSofa, restoredSofa);
  report("company 2 sofa sets, #6228 -> this PR (receipt fallback back)", c2Sofa, newSofa, restoredSofa);
  report("company 2 sofa sets, pre-#6228 -> this PR (must be 0)", c2Sofa, oldSofa, restoredSofa);
  report("company 2 pooled lines, #6228 -> this PR", c2Needs, newC2, restoredC2);
  report("company 2 pooled lines, pre-#6228 -> this PR (must be 0)", c2Needs, oldC2, restoredC2);
} finally {
  await pg.end({ timeout: 5 });
}
