// The AI Connector's server-drawn PDFs (src/services/mcp-pdf.ts): a real Sales Order
// and Purchase Order rendered on the Worker path by the browser's own generator,
// with the real Noto Sans SC subsets from frontend/public/fonts. Light project:
// it reads those font files from disk, which workerd cannot.
//
// The text is checked through the PDF's own ToUnicode maps (with the CJK font
// embedded every string is drawn as glyph ids), so "contains 陈大文" means a
// reader that copies text out of the file gets 陈大文 back.
//
// MCP_PDF_OUT=<dir> writes the two PDFs there, for looking at them.
import { describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
// @ts-ignore -- qrcode-generator ships its own .d.ts but the typings don't resolve (same pragma as src/services/printQr.ts)
import qrcode from "qrcode-generator";
import {
  creditNotePdf,
  deliveryOrderPdf,
  deliveryReturnPdf,
  grnPdf,
  paymentVoucherPdf,
  PdfReadError,
  purchaseInvoicePdf,
  purchaseOrderPdf,
  salesInvoicePdf,
  salesOrderPdf,
  type PdfReader,
} from "../src/services/mcp-pdf";
import { imageSize, pdfImageFromBytes } from "../src/lib/pdf-image";
import { BRANDING, FABRICS, PAYMENTS, PO, PO_ID, SO, TINY_JPEG } from "./mcpServerPdf.fixtures";

const here = dirname(fileURLToPath(import.meta.url));
const ERP_ORIGIN = "https://erp.houzscentury.com";
const SCAN_TOKEN = "k3m9p2vx7q";
const FONTS = resolve(here, "../../frontend/public");

type Fail = { status: number; message: string };

/** A reader that answers from fixtures, the way routes/mcp.ts answers from the ERP. */
function fixtureReader(over: { json?: Record<string, unknown | Fail>; branding?: typeof BRANDING; scanToken?: string | null } = {}): PdfReader & { reads: string[] } {
  const reads: string[] = [];
  const table: Record<string, unknown> = {
    "/api/branding": over.branding ?? BRANDING,
    "/api/scm/mfg-sales-orders/HC-SO-099001": SO,
    "/api/scm/mfg-sales-orders/HC-SO-099001/payments": PAYMENTS,
    "/api/scm/fabric-tracking": FABRICS,
    "/api/scm/mfg-products/categories": { categories: [{ code: "SOFA", name: "Sofa", isActive: true }, { code: "MATTRESS", name: "Mattress", isActive: true }] },
    [`/api/scm/mfg-purchase-orders/${PO_ID}`]: PO,
    "/api/scm/inventory/warehouses?includeInactive=true": { warehouses: [{ id: "wh-1", code: "WH-KL", location: "Lot 5, Jalan Gudang, 47100 Puchong" }] },
    "/api/scm/suppliers/sup-1": { supplier: { id: "sup-1", code: "S-CN01", name: "佛山市家具有限公司", fax: "+86 757 1234 0000", payment_terms: "NET 30" }, bindings: [] },
    ...over.json,
  };
  return {
    reads,
    origin: ERP_ORIGIN,
    async doScanToken(doId: string) {
      reads.push(`scan-token:${doId}`);
      return over.scanToken === undefined ? SCAN_TOKEN : over.scanToken;
    },
    async json<T>(path: string): Promise<T> {
      reads.push(path);
      if (!(path in table)) throw new PdfReadError(404, `no fixture for ${path}`, "missing");
      const v = table[path] as { status?: number; message?: string };
      if (v && typeof v.status === "number" && typeof v.message === "string") throw new PdfReadError(v.status, v.message, "fixture");
      return structuredClone(v) as T;
    },
    async bytes(path: string) {
      reads.push(path);
      if (path.includes("/photos/") && !path.includes(".thumb")) return { status: 200, contentType: "image/jpeg", companyCode: null, body: TINY_JPEG.slice() };
      return { status: 404, contentType: "application/json", companyCode: null, body: new Uint8Array() };
    },
    async asset(path: string) {
      return new Uint8Array(readFileSync(resolve(FONTS, `.${path}`)));
    },
  };
}

/* ── reading the text back out of the PDF ─────────────────────────────────── */

const inflated = (pdf: Uint8Array): string =>
  Buffer.from(pdf)
    .toString("latin1")
    .replace(/stream\n([\s\S]*?)\nendstream/g, (whole, body: string) => {
      try {
        return `stream\n${inflateSync(Buffer.from(body, "latin1")).toString("latin1")}\nendstream`;
      } catch {
        return whole;
      }
    });

/** Every string drawn on the pages, decoded through the fonts' ToUnicode maps (glyph id → character). */
function pdfText(pdf: Uint8Array): string {
  const raw = inflated(pdf);
  const map = new Map<string, string>();
  for (const block of raw.match(/beginbfchar([\s\S]*?)endbfchar/g) ?? []) {
    for (const m of block.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      map.set(m[1].toLowerCase().padStart(4, "0"), String.fromCodePoint(parseInt(m[2], 16)));
    }
  }
  const out: string[] = [];
  for (const m of raw.matchAll(/<([0-9a-fA-F]+)>\s*Tj|\(((?:\\.|[^\\)])*)\)\s*Tj/g)) {
    if (m[1]) {
      let s = "";
      for (let i = 0; i < m[1].length; i += 4) s += map.get(m[1].slice(i, i + 4).toLowerCase()) ?? "?";
      out.push(s);
    } else out.push(m[2]);
  }
  return out.join("\n");
}

const writeOut = (name: string, pdf: { bytes: Uint8Array; pages: number; ms: number }) => {
  const dir = process.env.MCP_PDF_OUT;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, name), pdf.bytes);
  writeFileSync(resolve(dir, `${name}.json`), JSON.stringify({ pages: pdf.pages, bytes: pdf.bytes.byteLength, ms: pdf.ms }));
};

describe("server Sales Order PDF", () => {
  it("is the real document: Chinese fields readable, totals and payments printed, cancelled line left out", async () => {
    const pdf = await salesOrderPdf(fixtureReader(), "HC-SO-099001");
    writeOut("so.pdf", pdf);
    expect(Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
    expect(pdf.filename).toBe("HC-SO-099001-陈大文 Tan Dai Wen.pdf");
    expect(pdf.pages).toBeGreaterThanOrEqual(2);
    const raw = inflated(pdf.bytes);
    expect(raw).toContain("/BaseFont /NotoSansSC"); // the CJK subset is embedded, not helvetica mojibake
    const text = pdfText(pdf.bytes);
    expect(text).toContain("SALES ORDER");
    expect(text).toContain("HC-SO-099001");
    expect(text).toContain("陈大文");
    expect(text).toContain("请在星期六送货");
    expect(text).toContain("Example Living Sdn Bhd"); // the document company's letterhead
    expect(text).toContain("PAYMENTS RECEIVED");
    expect(text).toContain("MDL-039");
    expect(text).not.toContain("MDL-040"); // the cancelled line
    expect(text).toContain("ITEM PHOTOS");
    expect(raw).toMatch(/\/Subtype \/Image/); // the line photo is in the file
  });

  it("makes no document when the person cannot read the order", async () => {
    const r = fixtureReader({ json: { "/api/scm/mfg-sales-orders/HC-SO-099001": { status: 403, message: "Not available to your role" } } });
    await expect(salesOrderPdf(r, "HC-SO-099001")).rejects.toMatchObject({ status: 403 });
  });

  it("makes no document when the payments cannot be read (a blank ledger would tell the customer they owe everything)", async () => {
    const r = fixtureReader({ json: { "/api/scm/mfg-sales-orders/HC-SO-099001/payments": { status: 403, message: "Not available to your role" } } });
    await expect(salesOrderPdf(r, "HC-SO-099001")).rejects.toMatchObject({ status: 403 });
  });

  it("keeps two concurrent renders on their own company's letterhead", async () => {
    const other = { ...BRANDING, branding: { ...BRANDING.branding, companyName: "Second Company Bhd" }, companyCode: "OTHER" };
    const [a, b] = await Promise.all([salesOrderPdf(fixtureReader(), "HC-SO-099001"), salesOrderPdf(fixtureReader({ branding: other }), "HC-SO-099001")]);
    expect(pdfText(a.bytes)).toContain("Example Living Sdn Bhd");
    expect(pdfText(a.bytes)).not.toContain("Second Company Bhd");
    expect(pdfText(b.bytes)).toContain("Second Company Bhd");
    expect(pdfText(b.bytes)).not.toContain("Example Living Sdn Bhd");
  });
});

describe("server Purchase Order PDF", () => {
  it("prints the supplier's Chinese name, the ship-to warehouse and the revision number", async () => {
    const reader = fixtureReader();
    const pdf = await purchaseOrderPdf(reader, PO_ID);
    writeOut("po.pdf", pdf);
    expect(pdf.filename).toBe("HC-PO-2611-001_R1-佛山市家具有限公司.pdf");
    const text = pdfText(pdf.bytes);
    expect(text).toContain("PURCHASE ORDER");
    expect(text).toContain("HC-PO-2611-001_R1");
    expect(text).toContain("佛山市家具有限公司");
    expect(text).toContain("包装要加固");
    expect(text).toContain("WH-KL");
    expect(text).toContain("SUP-1");
    expect(reader.reads).toContain("/api/scm/suppliers/sup-1");
  });
});

const SI = {
  salesInvoice: {
    invoice_number: "HC-INV-2611-001", status: "SENT", so_doc_no: "HC-SO-099001", debtor_code: "C-1", debtor_name: "陈大文 Tan Dai Wen",
    invoice_date: "2026-11-20", due_date: "2026-12-20", currency: "MYR", subtotal_sen: 250000, discount_sen: 0, tax_sen: 0, total_sen: 250000, paid_sen: 50000,
    notes: "请在星期六送货", address1: "12 Jalan Contoh", city: "Puchong", state: "Selangor", postcode: "47100", phone: "0123456789",
  },
  items: [{ item_code: "MDL-039", description: "Sofa 3 seater", qty: 1, unit_price_sen: 250000, line_total_sen: 250000 }],
};
const GRN = {
  grn: {
    grn_number: "HC-GRN-2611-001", status: "POSTED", received_at: "2026-11-21", delivery_note_ref: "DN-88", notes: null, posted_at: "2026-11-21",
    supplier_id: "sup-1", warehouse_name: "KL Warehouse", supplier: { code: "S-CN01", name: "佛山市家具有限公司" }, purchase_order: { id: "po-1", po_number: "HC-PO-2611-001" },
  },
  items: [{ item_code: "MDL-039", material_name: "Sofa frame", qty_received: 2, qty_accepted: 2, qty_rejected: 0, rejection_reason: null, unit_price_sen: 80000, supplier_sku: "FS-39" }],
};

describe("server Sales Invoice and GRN PDFs (round 4)", () => {
  it("draws the sales invoice with the ERP page's own layout, payments and Chinese text", async () => {
    const reader = fixtureReader({ json: { "/api/scm/sales-invoices/inv-1": SI } });
    const pdf = await salesInvoicePdf(reader, "inv-1");
    writeOut("si.pdf", pdf);
    expect(pdf.filename).toBe("HC-INV-2611-001-陈大文 Tan Dai Wen.pdf");
    const text = pdfText(pdf.bytes);
    expect(text).toContain("SALES INVOICE");
    expect(text).toContain("HC-INV-2611-001");
    expect(text).toContain("陈大文");
    expect(text).toContain("Payments received");
    expect(text).toContain("Example Living Sdn Bhd");
  });

  it("draws the GRN with the supplier's Chinese name and the receiving warehouse", async () => {
    const reader = fixtureReader({ json: { "/api/scm/grns/grn-1": GRN } });
    const pdf = await grnPdf(reader, "grn-1");
    writeOut("grn.pdf", pdf);
    expect(pdf.filename).toBe("HC-GRN-2611-001-佛山市家具有限公司.pdf");
    const text = pdfText(pdf.bytes);
    expect(text).toContain("GOODS RECEIPT NOTE");
    expect(text).toContain("佛山市家具有限公司");
    expect(text).toContain("KL Warehouse");
    expect(text).toContain("FS-39");
  });

  it("makes no document when the person cannot read the invoice or the GRN", async () => {
    const r = fixtureReader({ json: { "/api/scm/sales-invoices/inv-1": { status: 403, message: "Not available to your role" }, "/api/scm/grns/grn-1": { status: 403, message: "Not available to your role" } } });
    await expect(salesInvoicePdf(r, "inv-1")).rejects.toMatchObject({ status: 403 });
    await expect(grnPdf(r, "grn-1")).rejects.toMatchObject({ status: 403 });
  });
});

describe("pdf-image", () => {
  it("embeds JPEG / PNG as they are and refuses what jsPDF cannot take", () => {
    expect(imageSize(TINY_JPEG.slice(), "image/jpeg")).toEqual({ w: 16, h: 12 });
    expect(pdfImageFromBytes(TINY_JPEG.slice())?.format).toBe("JPEG");
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0, 0, 0]);
    expect(pdfImageFromBytes(webp)).toBeNull();
    expect(pdfImageFromBytes(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

/* ── round 5: DO, PI, CN, DR, PV (owner 2026-12-12) ──────────────────────── */

const DO = {
  deliveryOrder: {
    id: "do-1", do_number: "HC-DO-2612-001", status: "DISPATCHED", do_date: "2026-12-10", so_doc_no: "HC-SO-099001",
    debtor_code: "C-1", debtor_name: "陈大文 Tan Dai Wen", expected_delivery_at: "2026-12-12", dispatched_at: null, signed_at: null, delivered_at: null,
    driver_name: "Ali", vehicle: "WXY 1234", address1: "12 Jalan Contoh", address2: null, city: "Puchong", state: "Selangor", postcode: "47100",
    phone: "0123456789", notes: "请在星期六送货", m3_total_milli: 2500, salesperson_name: "Mei Ling", warehouse_name: "KL Warehouse",
  },
  items: [
    { id: "line-1", item_code: "MDL-039", description: "Sofa 3 seater", qty: 1, m3_milli: 2500, unit_price_sen: 250000, source_pos: ["HC-PO-2611-001"], racks: ["Rack R12.1"] },
  ],
};
const PI = {
  purchaseInvoice: {
    invoice_number: "HC-PI-2612-001", supplier_invoice_ref: "INV-88", status: "POSTED", invoice_date: "2026-12-01", due_date: "2026-12-31", currency: "MYR",
    subtotal_sen: 160000, tax_sen: 0, total_sen: 160000, paid_sen: 0, notes: null, supplier_id: "sup-1", supplier: { code: "S-CN01", name: "佛山市家具有限公司" },
    purchase_order: { po_number: "HC-PO-2611-001" }, grn: { grn_number: "HC-GRN-2611-001" },
  },
  items: [{ item_code: "MDL-039", material_name: "Sofa frame", qty: 2, unit_price_sen: 80000, line_total_sen: 160000, supplier_sku: "FS-39" }],
};
const ACCOUNTS = { accounts: [{ account_code: "500-000", account_name: "Sales Return" }, { account_code: "310-000", account_name: "Maybank Current" }, { account_code: "400-000", account_name: "Trade Creditors" }] };
const CN = {
  note: {
    id: "cn-1", note_number: "HC-CN-2612-001", kind: "CN", status: "POSTED", note_date: "2026-12-05", party_name: "陈大文 Tan Dai Wen", party_code: "C-1",
    so_doc_no: "HC-SO-099001", source_doc_no: null, sales_invoice_number: "HC-INV-2611-001", reason: "Damaged armrest", total_sen: 30000, je_no: "JE-1",
  },
  lines: [{ description: "Armrest discount", account_code: "500-000", amount_sen: 30000 }],
  allocations: [{ number: "HC-INV-2611-001", docDate: "2026-11-20", docTotalSen: 250000, amountSen: 30000, appliedSen: 30000 }],
};
const DR = {
  deliveryReturn: {
    return_number: "HC-DR-2612-001", status: "RECEIVED", return_date: "2026-12-06", debtor_code: "C-1", debtor_name: "陈大文 Tan Dai Wen", reason: "Wrong colour",
    local_total_sen: 250000, note: "客户退货", delivery_order_id: "do-1", address1: "12 Jalan Contoh", city: "Puchong", customer_state: "Selangor", postcode: "47100", phone: "0123456789",
  },
  items: [{ item_code: "MDL-039", description: "Sofa 3 seater", qty_returned: 1, condition: "GOOD", unit_price_sen: 250000, line_total_sen: 250000 }],
};
const PV = {
  paymentVoucher: {
    pv_number: "HC-PV-2612-001", status: "POSTED", voucher_date: "2026-12-07", payee_name: "佛山市家具有限公司", credit_account_code: "310-000", total_sen: 160000,
    supplier: { code: "S-CN01", name: "佛山市家具有限公司" }, pay_bank: "Maybank", pay_account_no: "5140-1234-5678", submitted_by: "Mei Ling", submitted_at: "2026-12-06",
  },
  lines: [{ description: "Payment for HC-PI-2612-001", debit_account_code: "400-000", amount_sen: 160000 }],
  allocations: [{ invoiceNumber: "HC-PI-2612-001", supplierInvoiceRef: "INV-88", amountSen: 160000 }],
};

const DOC_JSON = {
  "/api/scm/delivery-orders-mfg/do-1": DO,
  "/api/scm/purchase-invoices/pi-1": PI,
  "/api/scm/credit-notes/cn-1": CN,
  "/api/scm/delivery-returns/dr-1": DR,
  "/api/scm/payment-vouchers/pv-1": PV,
  "/api/scm/accounting/accounts": ACCOUNTS,
};

/** The QR's dark modules as drawn in the PDF: the most common small filled square, laid on its grid (row, col from the top-left module). */
function drawnQr(pdf: Uint8Array): Set<string> {
  const squares: Array<{ x: number; y: number; w: number }> = [];
  for (const m of inflated(pdf).matchAll(/(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) re\s+f/g)) {
    const [x, y, w, h] = m.slice(1, 5).map(Number);
    if (w > 0 && w < 5 && Math.abs(w + h) < 0.01) squares.push({ x, y, w });
  }
  const bySize = new Map<string, typeof squares>();
  for (const q of squares) bySize.set(q.w.toFixed(2), [...(bySize.get(q.w.toFixed(2)) ?? []), q]);
  const mods = [...bySize.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  const x0 = Math.min(...mods.map((q) => q.x));
  const y0 = Math.max(...mods.map((q) => q.y));
  return new Set(mods.map((q) => `${Math.round((y0 - q.y) / q.w)},${Math.round((q.x - x0) / q.w)}`));
}

/** What the browser's DO print encodes for the same header: `${window.location.origin}/d/<token>`, level M, auto size. */
function browserQr(url: string): Set<string> {
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  const out = new Set<string>();
  for (let r = 0; r < qr.getModuleCount(); r += 1) for (let c = 0; c < qr.getModuleCount(); c += 1) if (qr.isDark(r, c)) out.add(`${r},${c}`);
  return out;
}

describe("server Delivery Order PDF", () => {
  it("is the DO page's print: Letter paper, the Chinese customer, picking columns and the scan QR the browser draws", async () => {
    const reader = fixtureReader({ json: DOC_JSON });
    const pdf = await deliveryOrderPdf(reader, "do-1");
    writeOut("do.pdf", pdf);
    expect(Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
    expect(pdf.pages).toBeGreaterThanOrEqual(1);
    expect(pdf.filename).toBe("HC-DO-2612-001-陈大文 Tan Dai Wen.pdf");
    expect(/\/MediaBox \[0 0 612\.?\d* 792\.?\d*\]/.test(Buffer.from(pdf.bytes).toString("latin1")), "Letter paper, as the DO page prints").toBe(true);
    const text = pdfText(pdf.bytes);
    expect(text).toContain("DELIVERY ORDER");
    expect(text).toContain("陈大文");
    expect(text).toContain("HC-PO-2611-001");
    expect(text).toContain("R12.1");
    expect(text).toContain("Mei Ling");
    expect(reader.reads).toContain("scan-token:do-1");
    expect(drawnQr(pdf.bytes)).toEqual(browserQr(`${ERP_ORIGIN}/d/${SCAN_TOKEN}`));
  });

  it("prints no QR when no token could be minted, as the browser does", async () => {
    const pdf = await deliveryOrderPdf(fixtureReader({ json: DOC_JSON, scanToken: null }), "do-1");
    expect(drawnQr(pdf.bytes).size).toBe(0);
  });

  it("names the salesperson from the staff list when the DO carries only an id", async () => {
    const bare = { ...DO, deliveryOrder: { ...DO.deliveryOrder, salesperson_name: null, salesperson_id: "staff-7" } };
    const reader = fixtureReader({ json: { ...DOC_JSON, "/api/scm/delivery-orders-mfg/do-1": bare, "/api/scm/staff": { staff: [{ id: "staff-7", name: "Ahmad Zaki" }] } } });
    expect(pdfText((await deliveryOrderPdf(reader, "do-1")).bytes)).toContain("Ahmad Zaki");
  });
});

describe("server Purchase Invoice, Credit Note, Delivery Return and Payment Voucher PDFs", () => {
  it("draws the purchase invoice with the supplier's Chinese name and its PO / GRN refs", async () => {
    const pdf = await purchaseInvoicePdf(fixtureReader({ json: DOC_JSON }), "pi-1");
    writeOut("pi.pdf", pdf);
    expect(Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
    expect(pdf.pages).toBeGreaterThanOrEqual(1);
    expect(pdf.filename).toBe("HC-PI-2612-001-佛山市家具有限公司.pdf");
    const text = pdfText(pdf.bytes);
    expect(text).toContain("PURCHASE INVOICE");
    expect(text).toContain("佛山市家具有限公司");
    expect(text).toContain("HC-GRN-2611-001");
    expect(text).toContain("FS-39");
  });

  it("draws the credit note with what it knocked off", async () => {
    const pdf = await creditNotePdf(fixtureReader({ json: DOC_JSON }), "cn-1");
    writeOut("cn.pdf", pdf);
    expect(Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
    expect(pdf.pages).toBeGreaterThanOrEqual(1);
    expect(pdf.filename).toBe("HC-CN-2612-001-陈大文 Tan Dai Wen.pdf");
    const text = pdfText(pdf.bytes);
    expect(text).toContain("CREDIT NOTE");
    expect(text).toContain("KNOCKED OFF AGAINST");
    expect(text).toContain("HC-INV-2611-001");
  });

  it("draws the delivery return from the record, mapped as the ERP's Print chain maps it", async () => {
    const pdf = await deliveryReturnPdf(fixtureReader({ json: DOC_JSON }), "dr-1");
    writeOut("dr.pdf", pdf);
    expect(Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
    expect(pdf.pages).toBeGreaterThanOrEqual(1);
    expect(pdf.filename).toBe("HC-DR-2612-001-陈大文 Tan Dai Wen.pdf");
    const text = pdfText(pdf.bytes);
    expect(text).toContain("DELIVERY RETURN");
    expect(text).toContain("客户退货");
    expect(text).toContain("Wrong colour");
  });

  it("draws the payment voucher page with the account names and the invoice it settles", async () => {
    const pdf = await paymentVoucherPdf(fixtureReader({ json: DOC_JSON }), "pv-1");
    writeOut("pv.pdf", pdf);
    expect(Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
    expect(pdf.pages).toBeGreaterThanOrEqual(1);
    expect(pdf.filename).toBe("HC-PV-2612-001-佛山市家具有限公司.pdf");
    const text = pdfText(pdf.bytes);
    expect(text).toContain("PAYMENT VOUCHER");
    expect(text).toContain("Trade Creditors");
    expect(text).toContain("HC-PI-2612-001");
  });

  it("makes no document when the person cannot read it: the reader's 403 comes back as no permission", async () => {
    const no = { status: 403, message: "Not available to your role" };
    const r = fixtureReader({ json: { ...DOC_JSON, ...Object.fromEntries(Object.keys(DOC_JSON).filter((k) => !k.endsWith("/accounts")).map((k) => [k, no])) } });
    for (const [draw, id] of [[deliveryOrderPdf, "do-1"], [purchaseInvoicePdf, "pi-1"], [creditNotePdf, "cn-1"], [deliveryReturnPdf, "dr-1"], [paymentVoucherPdf, "pv-1"]] as const) {
      await expect(draw(r, id)).rejects.toMatchObject({ name: "PdfReadError", status: 403, note: "fixture" });
    }
    expect(r.reads.some((p) => p.startsWith("scan-token:"))).toBe(false);
  });

  it("a voucher or note whose accounts the person cannot read is not printed with blank account names", async () => {
    const r = fixtureReader({ json: { ...DOC_JSON, "/api/scm/accounting/accounts": { status: 403, message: "Not available to your role" } } });
    await expect(paymentVoucherPdf(r, "pv-1")).rejects.toMatchObject({ status: 403 });
    await expect(creditNotePdf(r, "cn-1")).rejects.toMatchObject({ status: 403 });
  });
});
