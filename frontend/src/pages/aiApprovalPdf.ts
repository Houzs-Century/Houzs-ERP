import { authedFetch } from "../vendor/scm/lib/authed-fetch";
import type { Warehouse } from "../vendor/scm/lib/inventory-queries";
import { warehouseDeliverTo } from "../vendor/scm/lib/warehouse-deliver-to";

export type ApprovalAttach = { kind: "purchase_order" | "pc_order"; id: string };

type PdfLib = typeof import("../vendor/scm/lib/purchase-order-pdf");
type PoHeader = Parameters<PdfLib["purchaseOrderPdfForEmail"]>[0];
type PoItem = Parameters<PdfLib["purchaseOrderPdfForEmail"]>[1][number];
type Doc = { purchaseOrder: PoHeader & { purchase_location_id?: string | null; pc_number?: string | null }; items: PoItem[] };

/**
 * The supplier PDF for an approved AI send (owner 2026-12-15): rendered here, by the ERP's own PDF code, from the
 * document as it stands at the Approve click, exactly as the PO and PC Order pages do it. The AI never supplies it.
 */
export async function approvalPdf(attach: ApprovalAttach): Promise<string> {
  const path = attach.kind === "purchase_order" ? "mfg-purchase-orders" : "purchase-consignment-orders";
  const [doc, warehouses] = await Promise.all([
    authedFetch<Doc>(`/${path}/${encodeURIComponent(attach.id)}`),
    authedFetch<{ warehouses: Warehouse[] }>("/inventory/warehouses?includeInactive=true").then((r) => r.warehouses),
  ]);
  const wh = warehouses.find((w) => w.id === doc.purchaseOrder.purchase_location_id);
  const pdf = await import("../vendor/scm/lib/purchase-order-pdf");
  if (attach.kind === "purchase_order") {
    const header: PoHeader = { ...doc.purchaseOrder, ...warehouseDeliverTo(wh) };
    return (await pdf.purchaseOrderPdfForEmail(header, doc.items)).pdfBase64;
  }
  const header: PoHeader = { ...doc.purchaseOrder, po_number: doc.purchaseOrder.pc_number ?? doc.purchaseOrder.po_number, ...warehouseDeliverTo(wh) };
  return pdf.purchaseOrderPdfBase64(header, doc.items.map((it) => ({ ...it, photo_urls: [] })), { docTitle: "PURCHASE CONSIGNMENT ORDER" });
}
