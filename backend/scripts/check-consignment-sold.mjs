// Read-only census for the Consignment Sold list: per company, how many
// consignment units delivery orders shipped, how many of them came through a
// stock transfer, how many trace to a PC Receive, and how many transferred
// consignment units carry no batch (so the trace cannot follow them).
// SELECTs only. Prints counts and document numbers, never money or customer names.
// Exits 0 for every real answer; only an unreachable database exits non-zero.
// RE-RUN: safe any time, it writes nothing.
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { buildConsignmentSoldRows } from "../src/scm/lib/consignment-sold-trace.ts";
import { isConsignmentLotSource } from "../src/scm/lib/inventory-movements.ts";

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
const notice = (msg) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${msg}` : msg);
const pg = postgres(url, { ssl: "require", prepare: false, max: 1 });

try {
  const companies = await pg`SELECT id, code FROM public.companies ORDER BY id`;
  for (const co of companies) {
    const lotsAll = await pg`
      SELECT id, item_code, variant_key, batch_no, source_doc_type, source_doc_id::text AS source_doc_id, source_doc_no, received_at::text AS received_at
        FROM scm.inventory_lots
       WHERE company_id = ${co.id}
         AND (source_doc_type IN ('PC_RECEIVE','PC_RETURN','PURCHASE_CONSIGNMENT_NOTE')
              OR source_doc_no ILIKE '%PCR-%' OR batch_no ILIKE '%PCO-%' OR batch_no ILIKE '%PCR-%')`;
    const lots = lotsAll.filter((l) => isConsignmentLotSource(l.source_doc_type, l.source_doc_no, l.batch_no));
    if (lots.length === 0) {
      notice(`${co.code}: no consignment lots`);
      continue;
    }
    const lotIds = lots.map((l) => l.id);
    const consumptions = await pg`
      SELECT lot_id::text AS lot_id, qty_consumed, source_doc_type, source_doc_id::text AS source_doc_id, item_code, variant_key, consumed_at::text AS consumed_at
        FROM scm.inventory_lot_consumptions
       WHERE company_id = ${co.id} AND source_doc_type IN ('DO','STOCK_TRANSFER') AND lot_id = ANY(${lotIds}::uuid[])`;
    const heads = await pg`
      SELECT id::text AS id, receive_number, purchase_consignment_order_id::text AS pc_order_id, pc_order_no, supplier_id::text AS supplier_id, received_at::text AS received_at, status::text AS status
        FROM scm.purchase_consignment_receives WHERE company_id = ${co.id}`;
    const items = heads.length === 0 ? [] : await pg`
      SELECT id::text AS id, pc_receive_id::text AS pc_receive_id, item_code, pc_order_item_id::text AS pc_order_item_id, qty_accepted
        FROM scm.purchase_consignment_receive_items WHERE pc_receive_id = ANY(${heads.map((h) => h.id)}::uuid[])`;
    const receives = heads.map((h) => ({
      ...h,
      items: items.filter((i) => i.pc_receive_id === h.id).map((i) => ({ id: i.id, item_code: i.item_code, pc_order_item_id: i.pc_order_item_id, qty_accepted: Number(i.qty_accepted ?? 0), variant_label: null })),
    }));
    const movesAll = await pg`
      SELECT source_doc_id::text AS source_doc_id, item_code, variant_key, batch_no, qty::int AS qty, created_at::text AS created_at
        FROM scm.inventory_movements
       WHERE company_id = ${co.id} AND movement_type = 'OUT' AND source_doc_type = 'DO'
         AND (batch_no ILIKE '%PCO-%' OR batch_no ILIKE '%PCR-%')`;
    const moveDoIds = [...new Set(movesAll.map((m) => m.source_doc_id))];
    const moveCons = moveDoIds.length === 0 ? [] : await pg`
      SELECT DISTINCT source_doc_id::text AS source_doc_id, item_code FROM scm.inventory_lot_consumptions
       WHERE company_id = ${co.id} AND source_doc_type = 'DO' AND source_doc_id = ANY(${moveDoIds}::uuid[])`;
    const consumedDoItem = new Set(moveCons.map((c) => `${c.source_doc_id}|${c.item_code}`));
    const doOutMovements = movesAll.filter((m) => !consumedDoItem.has(`${m.source_doc_id}|${m.item_code}`));
    notice(`${co.code}: DO stock-outs with a consignment batch and no lot-consumption row ${doOutMovements.length}`);
    const doIds = [...new Set([...consumptions.filter((c) => c.source_doc_type === "DO").map((c) => c.source_doc_id), ...doOutMovements.map((m) => m.source_doc_id)])];
    const dos = doIds.length === 0 ? [] : await pg`
      SELECT id::text AS id, do_number, so_doc_no, status::text AS status FROM scm.delivery_orders
       WHERE company_id = ${co.id} AND id = ANY(${doIds}::uuid[])`;
    const returned = doIds.length === 0 ? [] : await pg`
      SELECT di.delivery_order_id::text AS do_id, di.item_code, SUM(ri.qty_returned)::int AS qty
        FROM scm.delivery_return_items ri
        JOIN scm.delivery_returns r ON r.id = ri.delivery_return_id AND r.status::text <> 'CANCELLED' AND r.company_id = ${co.id}
        JOIN scm.delivery_order_items di ON di.id = ri.do_item_id
       WHERE di.delivery_order_id = ANY(${doIds}::uuid[])
       GROUP BY 1, 2`;
    const rows = buildConsignmentSoldRows({
      lots, consumptions: consumptions.map((c) => ({ ...c, qty_consumed: Number(c.qty_consumed) })), receives,
      dos: dos.map((d) => ({ ...d, customer_name: null })), suppliers: [],
      returnedByDoItem: new Map(returned.map((r) => [`${r.do_id}|${r.item_code}`, Number(r.qty)])), marks: [], doOutMovements,
    });
    const lotById = new Map(lots.map((l) => [l.id, l]));
    const viaTransfer = rows.length === 0 ? 0 : consumptions
      .filter((c) => c.source_doc_type === "DO" && (lotById.get(c.lot_id)?.source_doc_type ?? "") === "STOCK_TRANSFER" && !receives.some((r) => r.id === lotById.get(c.lot_id)?.source_doc_id))
      .reduce((a, c) => a + Number(c.qty_consumed), 0);
    const unbatchedTransferredOut = consumptions
      .filter((c) => c.source_doc_type === "STOCK_TRANSFER" && !receives.some((r) => r.id === c.source_doc_id) && !(lotById.get(c.lot_id)?.batch_no ?? "").trim())
      .reduce((a, c) => a + Number(c.qty_consumed), 0);
    const sum = (list, f) => list.reduce((a, r) => a + f(r), 0);
    notice(`${co.code}: consignment lots ${lots.length}; receives ${heads.length}`);
    notice(`${co.code}: receives with sold units ${new Set(rows.filter((r) => r.receiveId && r.qtySold > 0).map((r) => r.receiveId)).size} / ${heads.length}`);
    notice(`${co.code}: sold rows ${rows.length}; units shipped ${sum(rows, (r) => r.qtyShipped)}; returned ${sum(rows, (r) => r.qtyReturned)}; net sold ${sum(rows, (r) => r.qtySold)}`);
    notice(`${co.code}: units shipped from a lot opened by a stock transfer ${viaTransfer}`);
    notice(`${co.code}: rows traced to a PC Receive ${rows.filter((r) => r.receiveId).length} / ${rows.length}; DOs ${new Set(rows.map((r) => r.deliveryOrderId)).size}`);
    notice(`${co.code}: consignment units transferred out of a lot with no batch (trace cannot follow) ${unbatchedTransferredOut}`);
    for (const r of rows.slice(0, 40)) {
      notice(`${co.code}: ${r.doNumber ?? "?"} ${r.itemCode} shipped ${r.qtyShipped} returned ${r.qtyReturned} <- ${r.receiveNumber ?? "(no receive)"} / ${r.pcOrderNo ?? "-"}`);
    }
  }
} catch (e) {
  console.error(`query failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  await pg.end();
}
