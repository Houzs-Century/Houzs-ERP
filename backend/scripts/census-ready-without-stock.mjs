// Read-only census: company-1 hard-bound lines whose READY is not backed by goods
// on hand, and freed batches (PO line linked to a cancelled / closed sales line)
// still standing in the warehouse.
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
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { bindHardBoundBatches, freeBatchKey } from "../src/scm/lib/hard-bound-batch-binding.ts";
import { isHardBoundLine, HARD_BOUND_COMPANY_ID } from "../src/scm/lib/so-stock-allocation.ts";
import { resolveLineWarehouseId } from "../src/scm/lib/so-warehouse.ts";
import { isNonSellingWarehouseType } from "../src/scm/lib/non-selling-warehouse.ts";
import { computeVariantKey } from "../src/scm/shared/variant-key.ts";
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
    SELECT di.so_item_id, di.qty, d.status
    FROM scm.delivery_order_items di
    JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
    WHERE di.company_id = ${CO} AND di.so_item_id IS NOT NULL`;
  const products = await pg`SELECT code, category FROM scm.mfg_products WHERE company_id = ${CO}`;
  const warehouses = await pg`SELECT id, code, name, type FROM scm.warehouses WHERE company_id = ${CO}`;
  const stateMappings = await pg`SELECT state, warehouse_id FROM scm.state_warehouse_mappings WHERE company_id = ${CO}`;
  const lotRows = await pg`
    SELECT warehouse_id, item_code, variant_key, batch_no, qty_remaining, received_at
    FROM scm.inventory_lots
    WHERE company_id = ${CO} AND batch_no IS NOT NULL AND qty_remaining > 0`;
  const batchNos = [...new Set(lotRows.map((l) => l.batch_no))];
  const links = batchNos.length === 0 ? [] : await pg`
    SELECT p.po_number, pi.item_code, pi.so_item_id, pi.received_qty, i.cancelled, i.doc_no, s.status AS so_status
    FROM scm.purchase_order_items pi
    JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id
    JOIN scm.mfg_sales_order_items i ON i.id = pi.so_item_id
    JOIN scm.mfg_sales_orders s ON s.doc_no = i.doc_no AND s.company_id = i.company_id
    WHERE pi.company_id = ${CO} AND p.company_id = ${CO} AND pi.so_item_id IS NOT NULL
      AND pi.received_qty > 0 AND p.po_number = ANY(${batchNos})`;
  const ownReceived = await pg`
    SELECT pi.so_item_id, p.po_number
    FROM scm.purchase_order_items pi
    JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id
    WHERE pi.company_id = ${CO} AND pi.so_item_id IS NOT NULL AND pi.received_qty > 0`;

  const whById = new Map(warehouses.map((w) => [w.id, w]));
  const selling = (wh) => !isNonSellingWarehouseType(whById.get(wh)?.type ?? null);
  const masters = { warehouses, stateMappings };
  const catByCode = new Map(products.map((p) => [p.code, String(p.category ?? "").toUpperCase()]));
  const isSofa = (l) => catByCode.get(l.item_code) === "SOFA" || String(l.item_group ?? "").toUpperCase().includes("SOFA");
  const deliveredBy = new Map();
  for (const d of delivered) {
    if (!doCountsAsDelivered(d.status)) continue;
    deliveredBy.set(d.so_item_id, (deliveredBy.get(d.so_item_id) ?? 0) + Number(d.qty ?? 0));
  }
  const lots = lotRows.map((l) => ({
    warehouseId: l.warehouse_id, itemCode: l.item_code, variantKey: l.variant_key ?? "", batchNo: l.batch_no,
    qty: Number(l.qty_remaining ?? 0), receivedAt: l.received_at instanceof Date ? l.received_at.toISOString() : String(l.received_at ?? ""),
  }));
  const sellingLots = lots.filter((l) => selling(l.warehouseId));
  const freeCap = new Map();
  const ownBatches = new Map();
  for (const r of links) {
    const dead = r.cancelled === true || ["CANCELLED", "CLOSED"].includes(String(r.so_status ?? "").toUpperCase());
    if (dead) {
      const k = freeBatchKey(r.po_number, r.item_code);
      freeCap.set(k, (freeCap.get(k) ?? 0) + Number(r.received_qty ?? 0));
    } else {
      const own = ownBatches.get(r.so_item_id) ?? [];
      if (!own.includes(r.po_number)) own.push(r.po_number);
      ownBatches.set(r.so_item_id, own);
    }
  }
  const receivedPos = new Map();
  for (const r of ownReceived) {
    const s = receivedPos.get(r.so_item_id) ?? new Set();
    s.add(r.po_number);
    receivedPos.set(r.so_item_id, s);
  }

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
        need, ownBatches: ownBatches.get(l.id) ?? [], currentBatch: l.allocated_batch_no ?? null,
      },
    });
  }
  const binds = bindHardBoundBatches({ lines: bound.filter((b) => b.eligible).map((b) => b.bind), lots: sellingLots, freeCap });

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

  // Section 2: freed batches on hand, and who would bind them.
  const binderOf = new Map();
  for (const b of bound) {
    const r = binds.get(b.bind.id);
    if (r?.via !== "free" || !r.batchNo) continue;
    const k = `${r.batchNo}|${b.bind.itemCode}|${b.bind.variantKey}|${b.bind.warehouseId}`;
    binderOf.set(k, [...(binderOf.get(k) ?? []), `${b.row.doc_no} x${r.qtyReady}`]);
  }
  const freed = lots.filter((l) => (freeCap.get(freeBatchKey(l.batchNo, l.itemCode)) ?? 0) > 0);
  const freedUnits = freed.reduce((a, l) => a + l.qty, 0);
  notice(`company ${CO}: ${freed.length} open lot(s), ${freedUnits} unit(s), belong to a freed batch (PO line of a cancelled / closed sales line).`);
  out("batch_no | item_code | variant | warehouse (type) | qty on hand | free qty cap | would bind (oldest order first)");
  for (const l of freed.slice(0, LIMIT)) {
    const w = whById.get(l.warehouseId);
    const k = `${l.batchNo}|${l.itemCode}|${l.variantKey}|${l.warehouseId}`;
    out(`${l.batchNo} | ${l.itemCode} | ${l.variantKey || "-"} | ${w?.code ?? l.warehouseId} (${w?.type ?? "?"}) | ${l.qty} | ${freeCap.get(freeBatchKey(l.batchNo, l.itemCode))} | ${(binderOf.get(k) ?? ["nobody"]).join(", ")}`);
  }
  if (freed.length > LIMIT) out(`... ${freed.length - LIMIT} more (raise LIMIT to list them)`);
} finally {
  await pg.end({ timeout: 5 });
}
