// Read-only census: company-1 hard-bound lines whose READY is not backed by goods
// on hand; freed batches, stock-PO batches and no-PO stock-ins on hand and who
// would soft-bind them; live bound lines per binding kind; and the "would
// change" diff of the next sweep against what is stored now.
//
// Owner 2026-12-02: "Hard binding is the top rule. Below it, the 2990 rule
// applies." Below a line's own PO batch (hard binding), any lot no live hard
// binding holds is pooled (soft binding), matched on a NON-BLANK variant only;
// a soft-bound line keeps its units across sweeps (sticky).
//
// WHY. Until 2026-12-01 a company-1 bound line (bedframe, sofa, Sofa Accessory,
// dining, (SP) mattress) lit READY from its PO's received_qty alone. Transfers
// into a showroom, repair returns, write-offs and other DOs left it READY and DOs
// shipped into negative stock. The allocator now reads open lots of the line's
// own batch, or of a freed batch it binds (lib/hard-bound-batch-binding.ts). The
// next allocation sweep re-judges every line by itself; this census says, before
// and after that sweep, how many lines move and which freed batches exist.
//
// It runs the SAME decision as the allocator (bindHardBoundBatches, imported)
// over data read here with plain SELECTs. Strictly read-only: no writes, no
// transaction. Exits 0 for every real answer; only an unreachable database or a
// query error exits non-zero. No money is read or printed.
//
// Run: Actions -> "Run a backend script on production", script
// census-ready-without-stock.mjs, mode plan. Optional env: LIMIT=200 (rows
// listed per section; counts are always complete).
//
// Section 5 (owner 2026-12-02, "once converted to a PO it is hard binding from
// start to finish"): the lines the PO rule alone changes. The decision runs
// twice, with and without each line's live PO qty; a line that loses ready
// units waits for its PO, and the line that picks up the freed unit is listed.
//
// Section 6 (B4 / B10): the free cap of a company-1 PO batch is now also held
// to its on-hand units beyond what live owners still need (capFreeBatches), so
// a freed unit that shipped no longer leaves an owner's unit poolable; and the
// own-batch claim matches on the canonical variant key. Lists the lines the
// new cap moves off READY / PARTIAL (and any it lights), and the lines whose
// own batch is on hand only under an equivalently written variant key.
//
// Section 7 (owner 2026-12-02, 1A + 2A): status, previous rule -> this rule,
// for every company-1 bound line, sofa sets included. 1A: only own-PO units
// still to arrive (and own units bound) keep a line off free stock; received
// own units that are gone no longer do. 2A: a live line holds its PO's receipt
// only up to what it still needs and only when the PO line's variant is the
// line's; the rest is free stock. Both runs use the binders imported below;
// the previous rule's inputs are rebuilt here (its PO count netted delivered
// units by the ship stamp).
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { bindHardBoundBatches, batchColumnTarget, bindingKindOf, capFreeBatches, classifyPoBatches, freeBatchKey, heldQtyOf, isBlankVariantKey, linkedPoSupply, ownPoVariantMismatch } from "../src/scm/lib/hard-bound-batch-binding.ts";
import { bindHouzsSofaSets } from "../src/scm/lib/houzs-sofa-set-binding.ts";
import { sofaSetKey } from "../src/scm/shared/sofa-set-identity.ts";
import { isHardBoundLine, HARD_BOUND_COMPANY_ID } from "../src/scm/lib/so-stock-allocation.ts";
import { resolveLineWarehouseId } from "../src/scm/lib/so-warehouse.ts";
import { isNonSellingWarehouseType } from "../src/scm/lib/non-selling-warehouse.ts";
import { canonicalVariantKey, computeVariantKey } from "../src/scm/shared/variant-key.ts";
import { effectiveSoDelivery } from "../src/scm/shared/effective-delivery.ts";
import { doCountsAsDelivered } from "../src/scm/shared/do-shipped-states.ts";
import { SO_TERMINAL_STATES } from "../src/scm/shared/so-terminal-states.ts";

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

try {
  const companies = await pg`SELECT DISTINCT company_id FROM scm.mfg_sales_orders WHERE company_id IS NOT NULL ORDER BY company_id`;
  for (const { company_id } of companies) {
    if (Number(company_id) !== CO) {
      notice(`company ${company_id}: pooled by variant (not hard-bound) - nothing to report.`);
    }
  }

  const terminal = [...SO_TERMINAL_STATES];
  const lines = await pg`
    SELECT i.id, i.doc_no, i.item_code, i.item_group, i.variants, i.qty, i.warehouse_id,
           i.stock_status, i.stock_qty_ready, i.allocated_batch_no,
           s.sales_location, s.customer_state, s.customer_delivery_date, s.amended_delivery_date,
           s.processing_date, s.on_hold, s.status AS so_status
    FROM scm.mfg_sales_order_items i
    JOIN scm.mfg_sales_orders s ON s.doc_no = i.doc_no AND s.company_id = i.company_id
    WHERE i.company_id = ${CO} AND i.cancelled = false AND s.status <> ALL(${terminal})`;
  const delivered = await pg`
    SELECT di.so_item_id, di.qty, di.shipped_from, d.status
    FROM scm.delivery_order_items di
    JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
    WHERE di.company_id = ${CO} AND di.so_item_id IS NOT NULL`;
  const products = await pg`SELECT code, category FROM scm.mfg_products WHERE company_id = ${CO}`;
  const warehouses = await pg`SELECT id, code, name, type FROM scm.warehouses WHERE company_id = ${CO}`;
  const stateMappings = await pg`SELECT state, warehouse_id FROM scm.state_warehouse_mappings WHERE company_id = ${CO}`;
  const DEAD = ["CANCELLED", "CLOSED"];
  const boundCodes = [...new Set(lines
    .filter((l) => isHardBoundLine(l.item_group, l.item_code) || String(l.item_group ?? "").toUpperCase().includes("SOFA"))
    .map((l) => l.item_code))];
  const lotRows = boundCodes.length === 0 ? [] : await pg`
    SELECT warehouse_id, item_code, variant_key, batch_no, qty_remaining, received_at
    FROM scm.inventory_lots
    WHERE company_id = ${CO} AND qty_remaining > 0 AND item_code = ANY(${boundCodes})`;
  const batchNos = [...new Set(lotRows.map((l) => l.batch_no).filter(Boolean))];
  const poLines = batchNos.length === 0 ? [] : await pg`
    SELECT p.po_number, pi.id AS po_item_id, pi.item_code, pi.so_item_id, pi.received_qty, pi.item_group AS po_item_group, pi.variants AS po_variants,
           i.cancelled, i.qty AS so_qty, i.item_group AS so_item_group, i.variants AS so_variants, s.status AS so_status
    FROM scm.purchase_order_items pi
    JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id
    LEFT JOIN scm.mfg_sales_order_items i ON i.id = pi.so_item_id AND i.company_id = pi.company_id
    LEFT JOIN scm.mfg_sales_orders s ON s.doc_no = i.doc_no AND s.company_id = i.company_id
    WHERE pi.company_id = ${CO} AND p.company_id = ${CO}
      AND pi.received_qty > 0 AND p.po_number = ANY(${batchNos})`;
  const poNumbers = batchNos.length === 0 ? [] : await pg`
    SELECT po_number FROM scm.purchase_orders WHERE company_id = ${CO} AND po_number = ANY(${batchNos})`;
  const stockPoItemIds = poLines.filter((r) => !r.so_item_id).map((r) => r.po_item_id);
  const liveSlices = stockPoItemIds.length === 0 ? [] : await pg`
    SELECT a.purchase_order_item_id, a.so_item_id, i.id AS line_id, i.qty AS so_qty
    FROM scm.purchase_order_item_allocations a
    LEFT JOIN scm.mfg_sales_order_items i ON i.id = a.so_item_id AND i.company_id = a.company_id
    LEFT JOIN scm.mfg_sales_orders s ON s.doc_no = i.doc_no AND s.company_id = i.company_id
    WHERE a.company_id = ${CO} AND a.so_item_id IS NOT NULL AND a.purchase_order_item_id = ANY(${stockPoItemIds})
      AND (i.id IS NULL OR (i.cancelled = false AND s.status <> ALL(${DEAD})))`;
  const slicesAll = stockPoItemIds.length === 0 ? [] : await pg`
    SELECT a.purchase_order_item_id, a.so_item_id, i.id AS line_id, i.cancelled, i.qty AS so_qty, i.item_group AS so_item_group, i.variants AS so_variants, s.status AS so_status
    FROM scm.purchase_order_item_allocations a
    LEFT JOIN scm.mfg_sales_order_items i ON i.id = a.so_item_id AND i.company_id = a.company_id
    LEFT JOIN scm.mfg_sales_orders s ON s.doc_no = i.doc_no AND s.company_id = i.company_id
    WHERE a.company_id = ${CO} AND a.so_item_id IS NOT NULL AND a.purchase_order_item_id = ANY(${stockPoItemIds})
    ORDER BY a.id`;
  const ownReceived = await pg`
    SELECT pi.so_item_id, p.po_number
    FROM scm.purchase_order_items pi
    JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id
    WHERE pi.company_id = ${CO} AND pi.so_item_id IS NOT NULL AND pi.received_qty > 0`;

  const linkedDirect = await pg`
    SELECT pi.id, pi.so_item_id, pi.qty, pi.received_qty, pi.item_group, pi.variants, p.status, p.po_number
    FROM scm.purchase_order_items pi
    JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id
    WHERE pi.company_id = ${CO} AND p.company_id = ${CO} AND pi.so_item_id IS NOT NULL`;
  const linkedSlices = await pg`
    SELECT a.purchase_order_item_id, a.so_item_id, a.qty AS slice_qty, pi.qty, pi.received_qty, pi.item_group, pi.variants, p.status, p.po_number
    FROM scm.purchase_order_item_allocations a
    JOIN scm.purchase_order_items pi ON pi.id = a.purchase_order_item_id
    JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id
    WHERE a.company_id = ${CO} AND a.so_item_id IS NOT NULL`;
  const allSliced = new Set((await pg`
    SELECT DISTINCT purchase_order_item_id FROM scm.purchase_order_item_allocations WHERE company_id = ${CO}`).map((r) => r.purchase_order_item_id));
  const linkedRows = [
    ...linkedDirect.filter((r) => !allSliced.has(r.id)).map((r) => ({ ...r, slice_qty: null })),
    ...linkedSlices,
  ].map((r) => ({
    soItemId: r.so_item_id, poNumber: r.po_number, status: r.status, qty: r.qty == null ? null : Number(r.qty),
    receivedQty: r.received_qty == null ? null : Number(r.received_qty), poVariantKey: computeVariantKey(r.item_group ?? null, r.variants ?? null),
    sliceQty: r.slice_qty == null ? null : Number(r.slice_qty),
  }));
  const lineVariant = new Map(lines.map((l) => [l.id, computeVariantKey(l.item_group ?? null, l.variants ?? null)]));
  const supplyOld = linkedPoSupply(linkedRows, null);
  const supplyNew = linkedPoSupply(linkedRows, lineVariant);
  const poQtyBy = supplyOld.qty;
  const poNosBy = new Map([...supplyOld.poNos].map(([k, v]) => [k, [...v]]));
  const mismatchedLinks = linkedRows.filter((r) => lineVariant.has(r.soItemId) && ownPoVariantMismatch(r.poVariantKey, lineVariant.get(r.soItemId)));

  const whById = new Map(warehouses.map((w) => [w.id, w]));
  const selling = (wh) => !isNonSellingWarehouseType(whById.get(wh)?.type ?? null);
  const masters = { warehouses, stateMappings };
  const catByCode = new Map(products.map((p) => [p.code, String(p.category ?? "").toUpperCase()]));
  const isSofa = (l) => catByCode.get(l.item_code) === "SOFA" || String(l.item_group ?? "").toUpperCase().includes("SOFA");
  const deliveredBy = new Map();
  const shippedBy = new Map();
  for (const d of delivered) {
    if (!doCountsAsDelivered(d.status)) continue;
    deliveredBy.set(d.so_item_id, (deliveredBy.get(d.so_item_id) ?? 0) + Number(d.qty ?? 0));
    shippedBy.set(d.so_item_id, [...(shippedBy.get(d.so_item_id) ?? []), { qty: d.qty, shippedFrom: d.shipped_from ?? null }]);
  }
  const lots = lotRows.map((l) => ({
    warehouseId: l.warehouse_id, itemCode: l.item_code, variantKey: l.variant_key ?? "", batchNo: l.batch_no || null,
    qty: Number(l.qty_remaining ?? 0), receivedAt: l.received_at instanceof Date ? l.received_at.toISOString() : String(l.received_at ?? ""),
  }));
  const sellingLots = lots.filter((l) => selling(l.warehouseId));
  const poBatches = new Set(poNumbers.map((r) => r.po_number));
  const slicedLive = new Set(liveSlices.map((r) => r.purchase_order_item_id));
  const freeCapOld = new Map();
  const owedBy = new Map();
  const deadCap = new Map();
  const stockCap = new Map();
  const ownBatches = new Map();
  const add = (m, k, q) => m.set(k, (m.get(k) ?? 0) + q);
  for (const r of poLines) {
    const k = freeBatchKey(r.po_number, r.item_code);
    const q = Number(r.received_qty ?? 0);
    if (!r.so_item_id) {
      if (slicedLive.has(r.po_item_id)) {
        const sl = liveSlices.filter((x) => x.purchase_order_item_id === r.po_item_id);
        const seen = new Set();
        let still = 0;
        for (const x of sl) {
          if (seen.has(x.so_item_id)) continue;
          seen.add(x.so_item_id);
          still += x.line_id == null || x.so_qty == null ? Infinity : Math.max(0, Number(x.so_qty) - (deliveredBy.get(x.so_item_id) ?? 0));
        }
        add(owedBy, k, Math.min(q, still));
        continue;
      }
      add(freeCapOld, k, q);
      add(stockCap, k, q);
      continue;
    }
    const dead = r.cancelled === true || DEAD.includes(String(r.so_status ?? "").toUpperCase());
    if (dead) {
      add(freeCapOld, k, q);
      add(deadCap, k, q);
      continue;
    }
    add(owedBy, k, Math.min(q, r.so_qty == null ? Infinity : Math.max(0, Number(r.so_qty) - (deliveredBy.get(r.so_item_id) ?? 0))));
    const own = ownBatches.get(r.so_item_id) ?? [];
    if (!own.includes(r.po_number)) own.push(r.po_number);
    ownBatches.set(r.so_item_id, own);
  }
  const receivedPos = new Map();
  for (const r of ownReceived) {
    const s = receivedPos.get(r.so_item_id) ?? new Set();
    s.add(r.po_number);
    receivedPos.set(r.so_item_id, s);
  }

  const offOwnPo = (shipped, ownPoNos) => {
    let off = 0;
    for (const d of shipped) {
      const qty = Math.max(0, Number(d.qty ?? 0));
      const st = d.shippedFrom;
      if (!st || typeof st !== "object") continue;
      let elsewhere = Math.max(0, Number(st.adj_qty ?? 0));
      for (const p of st.pos ?? []) {
        if (!p.po || ownPoNos.has(String(p.po))) continue;
        elsewhere += p.qty == null ? qty : Math.max(0, Number(p.qty));
      }
      off += Math.min(qty, elsewhere);
    }
    return off;
  };
  const poQtyOld = (id) => Math.max(0, (poQtyBy.get(id) ?? 0) - Math.max(0, (deliveredBy.get(id) ?? 0) - offOwnPo(shippedBy.get(id) ?? [], new Set(poNosBy.get(id) ?? []))));
  const owners = new Map();
  const noteOwner = (id, r) => {
    if (id == null || r.line_id === null || owners.has(id)) return;
    owners.set(id, {
      dead: r.cancelled === true || DEAD.includes(String(r.so_status ?? "").toUpperCase()),
      stillOwed: r.so_qty == null ? Infinity : Math.max(0, Number(r.so_qty) - (deliveredBy.get(id) ?? 0)),
      variantKey: computeVariantKey(r.so_item_group ?? null, r.so_variants ?? null),
    });
  };
  for (const r of poLines) if (r.so_item_id && r.so_qty !== null) noteOwner(r.so_item_id, { ...r, line_id: r.so_item_id });
  for (const r of slicesAll) noteOwner(r.so_item_id, r);
  const sliceOwners = new Map();
  for (const r of slicesAll) sliceOwners.set(r.purchase_order_item_id, [...(sliceOwners.get(r.purchase_order_item_id) ?? []), r.so_item_id]);
  const classified = classifyPoBatches({
    received: poLines.map((r) => ({
      poItemId: r.po_item_id, poNumber: r.po_number, itemCode: r.item_code, soItemId: r.so_item_id ?? null,
      receivedQty: Number(r.received_qty ?? 0), poVariantKey: computeVariantKey(r.po_item_group ?? null, r.po_variants ?? null),
    })),
    sliceOwners, owners, lots: sellingLots,
  });

  const bound = [];
  for (const l of lines) {
    if (!isHardBoundLine(l.item_group, l.item_code) && !isSofa(l)) continue;
    const need = Number(l.qty ?? 0) - (deliveredBy.get(l.id) ?? 0);
    if (need <= 0) continue;
    const wh = resolveLineWarehouseId(l.warehouse_id, l, masters);
    bound.push({
      row: l,
      eligible: !!l.processing_date && l.on_hold !== true && (wh == null || selling(wh)),
      bind: {
        id: l.id, docNo: l.doc_no,
        deliveryDate: effectiveSoDelivery({ customer_delivery_date: l.customer_delivery_date, amended_delivery_date: l.amended_delivery_date }),
        itemCode: l.item_code, variantKey: computeVariantKey(l.item_group ?? null, l.variants ?? null), warehouseId: wh,
        need, ownBatches: classified.ownBatchesBySoItem.get(l.id) ?? [], currentBatch: l.allocated_batch_no ?? null,
        heldQty: heldQtyOf(String(l.stock_status ?? "").toUpperCase(), Number(l.stock_qty_ready ?? 0)),
        poQty: supplyNew.toArrive.get(l.id) ?? 0,
      },
      oldOwn: ownBatches.get(l.id) ?? [],
      oldPoQty: poQtyOld(l.id),
    });
  }
  const freeCapPrev = capFreeBatches(freeCapOld, owedBy, sellingLots, new Map());
  const freeCap = classified.freeCap;
  const binds = bindHardBoundBatches({ lines: bound.filter((b) => b.eligible).map((b) => b.bind), lots: sellingLots, freeCap, poBatches });
  const bindsOldCap = bindHardBoundBatches({ lines: bound.filter((b) => b.eligible).map((b) => b.bind), lots: sellingLots, freeCap: freeCapOld, poBatches });
  const bindsNoPoRule = bindHardBoundBatches({ lines: bound.filter((b) => b.eligible).map((b) => ({ ...b.bind, poQty: 0 })), lots: sellingLots, freeCap, poBatches });

  // Section 1: READY (or PARTIAL) now, not backed by goods on hand.
  const why = (b) => {
    const own = [...(receivedPos.get(b.bind.id) ?? [])];
    if (own.length === 0) return "no received PO of its own";
    const mine = lots.filter((l) => own.includes(l.batchNo) && l.itemCode === b.bind.itemCode);
    if (mine.length === 0) return "own batch has no open lot (shipped, returned or adjusted out)";
    const sameSpec = mine.filter((l) => l.variantKey === b.bind.variantKey);
    if (sameSpec.length === 0) return "own batch on hand only under another variant (spec changed / drift)";
    if (sameSpec.every((l) => !selling(l.warehouseId))) return "own batch on hand only in a showroom / display / service warehouse";
    if (sameSpec.every((l) => l.warehouseId !== b.bind.warehouseId)) return "own batch on hand only in another selling warehouse";
    return "own batch on hand but claimed by an earlier line";
  };
  const losing = [];
  for (const b of bound) {
    const st = String(b.row.stock_status ?? "").toUpperCase();
    if (st !== "READY" && st !== "PARTIAL") continue;
    const now = Number(b.row.stock_qty_ready ?? 0);
    const got = b.eligible ? (binds.get(b.bind.id)?.qtyReady ?? 0) : 0;
    if (isSofa(b.row) && b.row.allocated_batch_no) {
      const covered = sellingLots.some((l) => l.batchNo === b.row.allocated_batch_no && l.itemCode === b.bind.itemCode
        && l.variantKey === b.bind.variantKey && l.warehouseId === b.bind.warehouseId);
      if (covered) continue;
    }
    if (got >= now) continue;
    losing.push({ b, now, got, reason: b.eligible ? why(b) : "no Processing Date, held, or non-selling warehouse" });
  }
  notice(`company ${CO}: ${losing.length} live hard-bound line(s) READY/PARTIAL now whose goods are not on hand (out of ${bound.length} live bound lines).`);
  const byReason = new Map();
  for (const x of losing) byReason.set(x.reason, (byReason.get(x.reason) ?? 0) + 1);
  for (const [r, n] of [...byReason].sort((a, b) => b[1] - a[1])) out(`  ${String(n).padStart(5)}  ${r}`);
  out("");
  out("doc_no | item_code | variant | warehouse | stored ready | on-hand ready | reason");
  for (const x of losing.slice(0, LIMIT)) {
    const wh = whById.get(x.b.bind.warehouseId)?.code ?? x.b.bind.warehouseId ?? "-";
    out(`${x.b.row.doc_no} | ${x.b.bind.itemCode} | ${x.b.bind.variantKey || "-"} | ${wh} | ${x.now} | ${x.got} | ${x.reason}`);
  }
  if (losing.length > LIMIT) out(`... ${losing.length - LIMIT} more (raise LIMIT to list them)`);
  out("");

  // Section 2: soft-bindable goods on hand (freed batch / stock PO / no PO), and who would bind them.
  const binderOf = new Map();
  for (const b of bound) {
    const r = binds.get(b.bind.id);
    if (r?.via !== "free") continue;
    const k = `${r.batchNo ?? ""}|${b.bind.itemCode}|${b.bind.warehouseId}`;
    binderOf.set(k, [...(binderOf.get(k) ?? []), `${b.row.doc_no} x${r.qtyReady}`]);
  }
  const sourceOf = (batchNo, itemCode) => {
    if (!batchNo || !poBatches.has(batchNo)) return "no PO";
    const k = freeBatchKey(batchNo, itemCode);
    if ((stockCap.get(k) ?? 0) > 0) return "stock PO";
    if ((deadCap.get(k) ?? 0) > 0) return "freed batch";
    return null;
  };
  for (const kind of ["freed batch", "stock PO", "no PO"]) {
    const set = lots.filter((l) => sourceOf(l.batchNo, l.itemCode) === kind);
    const blank = set.filter((l) => isBlankVariantKey(l.variantKey));
    notice(`company ${CO}: ${kind}: ${set.length} open lot(s), ${set.reduce((t, l) => t + l.qty, 0)} unit(s) on hand; ${blank.length} lot(s), ${blank.reduce((t, l) => t + l.qty, 0)} unit(s), carry a BLANK variant and will not bind.`);
    out("batch_no | item_code | variant set? | variant | warehouse (type) | qty on hand | would bind (oldest order first)");
    for (const l of set.slice(0, LIMIT)) {
      const w = whById.get(l.warehouseId);
      const k = `${l.batchNo ?? ""}|${l.itemCode}|${l.warehouseId}`;
      out(`${l.batchNo ?? "(no batch)"} | ${l.itemCode} | ${isBlankVariantKey(l.variantKey) ? "BLANK" : "yes"} | ${l.variantKey || "-"} | ${w?.code ?? l.warehouseId} (${w?.type ?? "?"}) | ${l.qty} | ${(binderOf.get(k) ?? ["nobody"]).join(", ")}`);
    }
    if (set.length > LIMIT) out(`... ${set.length - LIMIT} more (raise LIMIT to list them)`);
    out("");
  }

  // Section 3: live bound lines per binding kind, stored now and after the next sweep.
  const kindNow = new Map();
  const kindNext = new Map();
  for (const b of bound) {
    const own = [...(receivedPos.get(b.bind.id) ?? [])];
    const st = String(b.row.stock_status ?? "").toUpperCase();
    add(kindNow, bindingKindOf({ companyId: CO, hardBound: true, stockStatus: st, allocatedBatchNo: b.row.allocated_batch_no ?? null }, own).binding_kind ?? "none (not READY/PARTIAL)", 1);
    if (isSofa(b.row)) {
      add(kindNext, "sofa (complete-set rule, not projected)", 1);
      continue;
    }
    const r = b.eligible ? binds.get(b.bind.id) : undefined;
    add(kindNext, !r || r.qtyReady <= 0 ? "none (not READY/PARTIAL)" : r.via === "own" ? "po" : "stock", 1);
  }
  notice(`company ${CO}: live bound lines by binding kind (${bound.length} lines): po = hard binding (own PO), stock = soft binding.`);
  out("kind | stored now | after next sweep");
  for (const k of [...new Set([...kindNow.keys(), ...kindNext.keys()])].sort()) out(`${k} | ${kindNow.get(k) ?? 0} | ${kindNext.get(k) ?? 0}`);
  out("");

  // Section 4: would change - status, ready qty or batch vs stored, grouped by reason (non-sofa bound lines).
  const changes = [];
  for (const b of bound) {
    if (isSofa(b.row)) continue;
    const r = b.eligible ? binds.get(b.bind.id) : undefined;
    const got = Math.min(r?.qtyReady ?? 0, b.bind.need);
    const next = got >= b.bind.need ? "READY" : got > 0 ? "PARTIAL" : "PENDING";
    const cur = String(b.row.stock_status ?? "").toUpperCase();
    const target = batchColumnTarget(next === "PENDING" ? undefined : r, { ownBatches: b.bind.ownBatches, currentBatch: b.bind.currentBatch });
    const batchMoves = target !== undefined && target !== (b.row.allocated_batch_no ?? null);
    if (next === cur && !batchMoves && got === Number(b.row.stock_qty_ready ?? 0)) continue;
    let reason;
    if (next !== "PENDING" && cur !== next && r?.via === "free") {
      reason = `soft binding lights it (${sourceOf(r.batchNo, b.bind.itemCode) ?? "pooled"})`;
    } else if (next === "PENDING" && (cur === "READY" || cur === "PARTIAL")) {
      reason = `loses READY: ${b.eligible ? why(b) : "no Processing Date, held, or non-selling warehouse"}`;
    } else if (batchMoves) {
      reason = "allocated batch moves";
    } else {
      reason = `ready qty changes (${cur} -> ${next})`;
    }
    changes.push({ b, cur, next, target, reason });
  }
  notice(`company ${CO}: ${changes.length} non-sofa bound line(s) would change status, ready qty or batch on the next sweep.`);
  const byChange = new Map();
  for (const x of changes) byChange.set(x.reason, (byChange.get(x.reason) ?? 0) + 1);
  for (const [r, n] of [...byChange].sort((p, q) => q[1] - p[1])) out(`  ${String(n).padStart(5)}  ${r}`);
  out("");
  out("doc_no | item_code | variant | stored status / batch | next status / batch | reason");
  for (const x of changes.slice(0, LIMIT)) {
    const nb = x.target === undefined ? (x.b.row.allocated_batch_no ?? "-") : (x.target ?? "-");
    out(`${x.b.row.doc_no} | ${x.b.bind.itemCode} | ${x.b.bind.variantKey || "-"} | ${x.cur} / ${x.b.row.allocated_batch_no ?? "-"} | ${x.next} / ${nb} | ${x.reason}`);
  }
  if (changes.length > LIMIT) out(`... ${changes.length - LIMIT} more (raise LIMIT to list them)`);
  out("");

  // Section 5: what the PO rule alone changes (non-sofa bound lines).
  const poLosers = [];
  const poGainers = [];
  for (const b of bound) {
    if (isSofa(b.row) || !b.eligible) continue;
    const withRule = binds.get(b.bind.id)?.qtyReady ?? 0;
    const without = bindsNoPoRule.get(b.bind.id)?.qtyReady ?? 0;
    if (withRule < without) poLosers.push({ b, withRule, without });
    else if (withRule > without) poGainers.push({ b, withRule, without, batch: binds.get(b.bind.id)?.batchNo ?? null });
  }
  notice(`company ${CO}: PO rule - ${poLosers.length} line(s) give stock back and wait for their own PO; ${poGainers.length} line(s) pick up the freed stock.`);
  out("WAIT FOR OWN PO: doc_no | item_code | variant | warehouse | stored status | ready without rule -> with rule | linked PO(s) (units)");
  for (const x of poLosers.slice(0, LIMIT)) {
    const wh = whById.get(x.b.bind.warehouseId)?.code ?? x.b.bind.warehouseId ?? "-";
    out(`${x.b.row.doc_no} | ${x.b.bind.itemCode} | ${x.b.bind.variantKey || "-"} | ${wh} | ${String(x.b.row.stock_status ?? "-")} | ${x.without} -> ${x.withRule} | ${(poNosBy.get(x.b.bind.id) ?? []).join(", ")} (${x.b.bind.poQty})`);
  }
  if (poLosers.length > LIMIT) out(`... ${poLosers.length - LIMIT} more (raise LIMIT to list them)`);
  out("");
  out("PICK UP FREED STOCK: doc_no | item_code | variant | warehouse | stored status | ready without rule -> with rule | batch");
  for (const x of poGainers.slice(0, LIMIT)) {
    const wh = whById.get(x.b.bind.warehouseId)?.code ?? x.b.bind.warehouseId ?? "-";
    out(`${x.b.row.doc_no} | ${x.b.bind.itemCode} | ${x.b.bind.variantKey || "-"} | ${wh} | ${String(x.b.row.stock_status ?? "-")} | ${x.without} -> ${x.withRule} | ${x.batch ?? "(no batch)"}`);
  }
  if (poGainers.length > LIMIT) out(`... ${poGainers.length - LIMIT} more (raise LIMIT to list them)`);
  out("");

  // Section 6: B4 (free cap held to on hand beyond live owners' need) and B10 (own batch on canonical key).
  const statusOf = (got, need) => (got >= need ? "READY" : got > 0 ? "PARTIAL" : "PENDING");
  const capMoves = [];
  for (const b of bound) {
    if (isSofa(b.row) || !b.eligible) continue;
    const before = Math.min(bindsOldCap.get(b.bind.id)?.qtyReady ?? 0, b.bind.need);
    const after = Math.min(binds.get(b.bind.id)?.qtyReady ?? 0, b.bind.need);
    if (before !== after) capMoves.push({ b, before, after });
  }
  const capDropsReady = capMoves.filter((x) => statusOf(x.before, x.b.bind.need) === "READY" && statusOf(x.after, x.b.bind.need) !== "READY");
  const capLowered = [...freeCapOld].filter(([k, v]) => (freeCap.get(k) ?? 0) < v);
  notice(`company ${CO}: B4 free cap - ${capLowered.length} PO batch/item key(s) lose free units (${capLowered.reduce((t, [k, v]) => t + v - (freeCap.get(k) ?? 0), 0)} unit(s)); ${capMoves.length} non-sofa line(s) change ready qty, ${capDropsReady.length} of them drop from READY.`);
  out("B4: doc_no | item_code | variant | stored status | ready old cap -> new cap | next status");
  for (const x of capMoves.slice(0, LIMIT)) {
    out(`${x.b.row.doc_no} | ${x.b.bind.itemCode} | ${x.b.bind.variantKey || "-"} | ${String(x.b.row.stock_status ?? "-")} | ${x.before} -> ${x.after} | ${statusOf(x.after, x.b.bind.need)}`);
  }
  if (capMoves.length > LIMIT) out(`... ${capMoves.length - LIMIT} more (raise LIMIT to list them)`);
  out("");
  const canonOnly = [];
  for (const b of bound) {
    if (isSofa(b.row) || !b.eligible || b.bind.ownBatches.length === 0 || !b.bind.warehouseId) continue;
    const mine = sellingLots.filter((l) => b.bind.ownBatches.includes(l.batchNo) && l.itemCode === b.bind.itemCode && l.warehouseId === b.bind.warehouseId);
    const raw = mine.some((l) => l.variantKey === b.bind.variantKey);
    const canon = mine.some((l) => canonicalVariantKey(l.variantKey) === canonicalVariantKey(b.bind.variantKey));
    if (!raw && canon) canonOnly.push({ b, lotVk: mine.find((l) => canonicalVariantKey(l.variantKey) === canonicalVariantKey(b.bind.variantKey))?.variantKey });
  }
  notice(`company ${CO}: B10 own batch - ${canonOnly.length} non-sofa line(s) have their own batch on hand only under an equivalently written variant key (now claimed as own).`);
  out("B10: doc_no | item_code | line variant | lot variant | stored status | next status");
  for (const x of canonOnly.slice(0, LIMIT)) {
    const got = Math.min(binds.get(x.b.bind.id)?.qtyReady ?? 0, x.b.bind.need);
    out(`${x.b.row.doc_no} | ${x.b.bind.itemCode} | ${x.b.bind.variantKey || "-"} | ${x.lotVk || "-"} | ${String(x.b.row.stock_status ?? "-")} | ${statusOf(got, x.b.bind.need)}`);
  }
  if (canonOnly.length > LIMIT) out(`... ${canonOnly.length - LIMIT} more (raise LIMIT to list them)`);
  out("");

  // Section 7: status, previous rule -> this rule (1A + 2A), every bound line, sofa sets included.
  const eligibleBound = bound.filter((b) => b.eligible);
  const nonSofa = eligibleBound.filter((b) => !isSofa(b.row));
  const ownOnly = bindHardBoundBatches({ lines: nonSofa.map((b) => ({ ...b.bind, ownBatches: b.oldOwn, poQty: b.bind.need })), lots: sellingLots, freeCap: freeCapPrev, poBatches });
  const ownGot = new Map([...ownOnly].map(([id, r]) => [id, r.qtyReady]));
  const prevNonSofa = bindHardBoundBatches({
    lines: nonSofa.map((b) => ({ ...b.bind, ownBatches: b.oldOwn, poQty: Math.max(0, b.oldPoQty - (ownGot.get(b.bind.id) ?? 0)) })),
    lots: sellingLots, freeCap: freeCapPrev, poBatches,
  });
  const setsOf = (pick) => {
    const m = new Map();
    for (const b of eligibleBound.filter((x) => isSofa(x.row))) {
      const key = `${b.bind.warehouseId ?? "-"}|${sofaSetKey(b.row.doc_no, b.bind.itemCode)}`;
      const g = m.get(key) ?? { key, docNo: b.row.doc_no, deliveryDate: b.bind.deliveryDate, warehouseId: b.bind.warehouseId, lines: [] };
      g.lines.push(pick(b));
      m.set(key, g);
    }
    return [...m.values()];
  };
  const sofaLineOf = (b, ownBatchesX, poQtyX) => ({
    id: b.bind.id, itemCode: b.bind.itemCode, variantKey: b.bind.variantKey, need: b.bind.need,
    ownBatches: ownBatchesX, currentBatch: b.bind.currentBatch, heldQty: b.bind.heldQty, poQty: poQtyX,
  });
  const prevSofa = bindHouzsSofaSets({ sets: setsOf((b) => sofaLineOf(b, b.oldOwn, b.oldPoQty + (b.oldOwn.length > 0 ? 1 : 0))), lots: sellingLots, freeCap: freeCapPrev, poBatches, freeNeedsDs: true });
  const nextSofa = bindHouzsSofaSets({ sets: setsOf((b) => sofaLineOf(b, b.bind.ownBatches, b.bind.poQty)), lots: sellingLots, freeCap, poBatches, freeNeedsDs: true });
  const moved = [];
  for (const b of eligibleBound) {
    const sofaLine = isSofa(b.row);
    const was = Math.min((sofaLine ? prevSofa : prevNonSofa).get(b.bind.id)?.qtyReady ?? 0, b.bind.need);
    const now = Math.min((sofaLine ? nextSofa : binds).get(b.bind.id)?.qtyReady ?? 0, b.bind.need);
    const from = statusOf(was, b.bind.need);
    const to = statusOf(now, b.bind.need);
    if (from !== to) moved.push({ b, from, to, sofa: sofaLine });
  }
  const byMove = new Map();
  for (const x of moved) {
    const k = `${x.from} -> ${x.to}${x.sofa ? " (sofa)" : ""}`;
    byMove.set(k, (byMove.get(k) ?? 0) + 1);
  }
  notice(`company ${CO}: 1A+2A - ${moved.length} of ${eligibleBound.length} eligible bound line(s) change status (previous rule -> this rule); ${mismatchedLinks.length} live PO link(s) are of a variant their line no longer wants.`);
  for (const [k, n] of [...byMove].sort((p, q) => q[1] - p[1])) out(`  ${String(n).padStart(5)}  ${k}`);
  out("");
  out("1A+2A: doc_no | item_code | variant | warehouse | previous -> this rule | linked PO(s) | own batch previous -> now");
  for (const x of moved.slice(0, LIMIT)) {
    const wh = whById.get(x.b.bind.warehouseId)?.code ?? x.b.bind.warehouseId ?? "-";
    out(`${x.b.row.doc_no} | ${x.b.bind.itemCode} | ${x.b.bind.variantKey || "-"} | ${wh} | ${x.from} -> ${x.to} | ${(poNosBy.get(x.b.bind.id) ?? []).join(", ") || "-"} | ${x.b.oldOwn.join(", ") || "-"} -> ${x.b.bind.ownBatches.join(", ") || "-"}`);
  }
  if (moved.length > LIMIT) out(`... ${moved.length - LIMIT} more (raise LIMIT to list them)`);
  out("");
  out("2A variant: doc_no | item_code | line variant | PO | PO variant");
  const lineById = new Map(lines.map((l) => [l.id, l]));
  for (const r of mismatchedLinks.slice(0, LIMIT)) {
    const l = lineById.get(r.soItemId);
    out(`${l?.doc_no ?? r.soItemId} | ${l?.item_code ?? "-"} | ${lineVariant.get(r.soItemId) || "-"} | ${r.poNumber ?? "-"} | ${r.poVariantKey || "-"}`);
  }
  if (mismatchedLinks.length > LIMIT) out(`... ${mismatchedLinks.length - LIMIT} more (raise LIMIT to list them)`);
} finally {
  await pg.end({ timeout: 5 });
}
