// The server-drawn SO / PO PDFs inside workerd itself, not Node: jsPDF, the
// autotable plugin, Intl number formatting and the shared layout all have to
// work in the runtime production uses. The fixtures carry no Chinese, so no font
// file is needed (workerd has no filesystem); the Chinese path is covered in
// mcpServerPdf.test.ts.
import { env } from "cloudflare:test";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { filePart, PART_MAX_BYTES } from "../src/services/mcp-file-parts";
import mcpRoutes from "../src/routes/mcp";
import { deliveryOrderPdf, purchaseOrderPdf, salesOrderPdf, type PdfReader } from "../src/services/mcp-pdf";
import { BRANDING, FABRICS, PAYMENTS, PO, PO_ID, SO } from "./mcpServerPdf.fixtures";

const latin = <T>(v: T): T =>
  JSON.parse(JSON.stringify(v).replace(/[\u0080-￿]+/g, "x")) as T;

function reader(): PdfReader {
  const table: Record<string, unknown> = latin({
    "/api/branding": BRANDING,
    "/api/scm/mfg-sales-orders/HC-SO-099001": { ...SO, items: SO.items.map((l) => ({ ...l, photo_urls: null })) },
    "/api/scm/mfg-sales-orders/HC-SO-099001/payments": PAYMENTS,
    "/api/scm/fabric-tracking/lite": FABRICS,
    [`/api/scm/mfg-purchase-orders/${PO_ID}`]: PO,
    "/api/scm/inventory/warehouses?includeInactive=true": { warehouses: [{ id: "wh-1", code: "WH-KL", location: "Puchong" }] },
    "/api/scm/suppliers/sup-1": { supplier: { id: "sup-1", payment_terms: "NET 30" }, bindings: [] },
    "/api/scm/delivery-orders-mfg/do-1": {
      deliveryOrder: { id: "do-1", do_number: "HC-DO-2612-001", status: "DISPATCHED", do_date: "2026-12-10", so_doc_no: "HC-SO-099001", debtor_name: "Tan Dai Wen", salesperson_name: "Mei Ling", address1: "12 Jalan Contoh" },
      items: [{ id: "line-1", item_code: "MDL-039", description: "Sofa 3 seater", qty: 1, m3_milli: 2500, unit_price_sen: 0 }],
    },
  });
  return {
    origin: "https://erp.houzscentury.com",
    async doScanToken() {
      return "k3m9p2vx7q";
    },
    async json<T>(path: string): Promise<T> {
      if (!(path in table)) throw new Error(`no fixture for ${path}`);
      return structuredClone(table[path]) as T;
    },
    async bytes() {
      return { status: 404, contentType: "application/json", companyCode: null, body: new Uint8Array() };
    },
    async asset(path: string): Promise<Uint8Array> {
      throw new Error(`no font expected for a Latin document: ${path}`);
    },
  };
}

const content = (pdf: Uint8Array): string => new TextDecoder("latin1").decode(pdf);

describe("server PDFs in workerd", () => {
  it("draws the Sales Order", async () => {
    const pdf = await salesOrderPdf(reader(), "HC-SO-099001");
    expect(content(pdf.bytes.subarray(0, 5))).toBe("%PDF-");
    expect(pdf.pages).toBeGreaterThanOrEqual(2);
    expect(pdf.filename).toMatch(/^HC-SO-099001-/);
  });

  it("draws the Purchase Order", async () => {
    const pdf = await purchaseOrderPdf(reader(), PO_ID);
    expect(content(pdf.bytes.subarray(0, 5))).toBe("%PDF-");
    expect(pdf.pages).toBe(1);
    expect(pdf.filename).toMatch(/^HC-PO-2611-001_R1-/);
  });
});

describe("server Delivery Order PDF in workerd", () => {
  it("draws the DO with its scan QR (qrcode-generator runs in the Worker)", async () => {
    const pdf = await deliveryOrderPdf(reader(), "do-1");
    expect(content(pdf.bytes.subarray(0, 5))).toBe("%PDF-");
    expect(pdf.pages).toBe(1);
    expect(pdf.filename).toBe("HC-DO-2612-001-Tan Dai Wen.pdf");
  });
});

describe("the PDF goes back in the reply itself, in workerd", () => {
  it("a drawn Sales Order is one resource part carrying the PDF bytes", async () => {
    const pdf = await salesOrderPdf(reader(), "HC-SO-099001");
    const r = await filePart({ bytes: pdf.bytes, fileName: pdf.filename, mimeType: "application/pdf", uriKind: "sales_order", uriId: "HC-SO-099001", part: 1, callFor: (k) => `part ${k}` });
    expect(r).toMatchObject({ ok: true, meta: { parts: 1, part: 1 }, item: { type: "resource", resource: { mimeType: "application/pdf" } } });
    expect(JSON.stringify(r)).not.toMatch(/https?:\/\//);
  });

  it("pdf-lib cuts a PDF over 10 MB into whole PDFs by pages inside the Worker runtime", async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 12; i += 1) {
      const page = doc.addPage([200, 200]);
      page.node.addContentStream(doc.context.register(doc.context.stream(new TextEncoder().encode(`%${"x".repeat(1024 * 1024)}\n`))));
    }
    const bytes = await doc.save();
    const r = await filePart({ bytes, fileName: "big.pdf", mimeType: "application/pdf", uriKind: "grn", uriId: "g-1", part: 2, callFor: (k) => `part ${k}` });
    expect(r).toMatchObject({ ok: true, meta: { parts: 2, part: 2, pages: "10-12" } });
    expect(r.ok && r.meta.partSize).toBeLessThanOrEqual(PART_MAX_BYTES);
  });

  it("no download route is left: an old export or xlsx link is not served", async () => {
    const key = "k".repeat(43);
    for (const path of [`/export/${key}`, `/xlsx/${key}`]) expect((await mcpRoutes.request(path, {}, env)).status).toBe(404);
  });
});
