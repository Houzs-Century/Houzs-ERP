import { describe, expect, it, vi } from "vitest";
import type { DocRead } from "./mcp-get-document";
import type { RouteOut, RouteWriteRequest } from "./mcp-route-writes";
import { draftFromDocument, grnRequest, nameTokens, proposeFromDocument, purchaseInvoiceRequest, supplierMatches, toSen, ymd } from "./mcp-doc-intake";

const PO = {
  purchaseOrder: { id: "po-uuid-1", po_number: "ZZTEST-PO-0001", supplier_id: "sup-1", supplier: { id: "sup-1", code: "ZZS01", name: "ZZTEST Foam Supplier" } },
  items: [
    { id: "poi-1", item_code: "ZZ-FOAM-A", supplier_sku: "FA-100", material_kind: "raw_material", material_name: "ZZTEST foam A", qty: 10, received_qty: 4, unit_price_sen: 1200 },
    { id: "poi-2", item_code: "ZZ-FABRIC-B", supplier_sku: "", material_kind: "raw_material", material_name: "ZZTEST fabric B", qty: 5, received_qty: 0, unit_price_sen: 99000 },
  ],
};

const reader = (status = 200) => {
  const calls: string[] = [];
  const read = async (path: string): Promise<DocRead> => {
    calls.push(path);
    if (status !== 200) return { ok: false, status, message: "no", note: "" };
    return path === "/api/scm/mfg-purchase-orders/ZZTEST-PO-0001" ? { ok: true, status: 200, value: PO } : { ok: false, status: 404, message: "not found", note: "" };
  };
  return { read, calls };
};

const ARGS = { kind: "supplier_invoice", party: "ZZTEST Foam Supplier", document_no: "INV-778", date: "2026-12-10", po_number: "ZZTEST-PO-0001", lines: [{ code: "FA-100", qty: 4, unit_price_rm: 12.5 }, { description: "ZZTEST fabric B", qty: 2, unit_price_rm: "1,000.00" }] };

describe("reading what was printed", () => {
  it("dates and RM", () => {
    expect(ymd("2026-12-10")).toBe("2026-12-10");
    expect(ymd("2026-02-31x")).toBeNull();
    expect(toSen("RM 1,234.50")).toBe(123450);
    expect(toSen(-1)).toBeNull();
    expect(toSen("abc")).toBeNull();
  });
});

describe("the printed supplier", () => {
  const sup = { code: "ZZS01", name: "ZZTEST Foam Supplier Sdn. Bhd." };
  it("matches the code, or the name as whole words, punctuation and Sdn Bhd ignored", () => {
    expect(nameTokens("ZZTEST Foam Supplier Sdn. Bhd.")).toEqual(["zztest", "foam", "supplier"]);
    expect(supplierMatches("zzs01", sup)).toBe(true);
    expect(supplierMatches("ZZTEST FOAM SUPPLIER SDN BHD", sup)).toBe(true);
    expect(supplierMatches("ZZTEST Foam", sup)).toBe(true);
    expect(supplierMatches("ZZTEST Foam Supplier (M) Sdn Bhd, Johor", sup)).toBe(true);
    expect(supplierMatches("ZZTEST Fabric Supplier", sup)).toBe(false);
    expect(supplierMatches("ZZTEST Foam Supplier Sdn Bhd Johor", sup)).toBe(true);
  });
  it("never a stray substring or a short word", () => {
    expect(supplierMatches("a", sup)).toBe(false);
    expect(supplierMatches("oam", sup)).toBe(false);
    expect(supplierMatches("Foa", sup)).toBe(false);
    expect(supplierMatches("Sdn Bhd", sup)).toBe(false);
    expect(supplierMatches("Supplierx", sup)).toBe(false);
  });
});

describe("draftFromDocument (as the person, nothing written)", () => {
  it("matches the PO, its supplier and every line (by supplier SKU or name)", async () => {
    const { read, calls } = reader();
    const d = await draftFromDocument(read, ARGS);
    expect(d.ok && d.draft.ready).toBe(true);
    if (!d.ok) return;
    expect(d.draft.lines.map((l) => l.matched?.itemCode)).toEqual(["ZZ-FOAM-A", "ZZ-FABRIC-B"]);
    expect(calls).toEqual(["/api/scm/mfg-purchase-orders/ZZTEST-PO-0001"]);
  });

  it("lists EVERY mismatch and is not ready", async () => {
    const { read } = reader();
    const d = await draftFromDocument(read, { ...ARGS, party: "Other Sdn Bhd", lines: [{ code: "NOPE", qty: 1, unit_price_rm: 1 }, { code: "FA-100", qty: 0, unit_price_rm: 1 }, { code: "FA-100", qty: 1 }] });
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    expect(d.draft.ready).toBe(false);
    expect(d.draft.unmatched).toEqual([
      'supplier: "Other Sdn Bhd" is not the supplier on ZZTEST-PO-0001 (ZZTEST Foam Supplier)',
      "line 1: NOPE is not a line on ZZTEST-PO-0001",
      "line 2: no readable quantity",
      "line 3: no readable unit price",
    ]);
  });

  it("a PO the person cannot open is a mismatch, not a draft", async () => {
    const d = await draftFromDocument(reader(404).read, ARGS);
    expect(d.ok && d.draft.unmatched[0]).toBe("purchase order: no purchase order ZZTEST-PO-0001 you can open");
    expect(d.ok && d.draft.ready).toBe(false);
  });

  it("refuses kinds that are not live yet and bad input", async () => {
    const { read } = reader();
    expect((await draftFromDocument(read, { ...ARGS, kind: "customer_po" })).ok).toBe(false);
    expect((await draftFromDocument(read, { ...ARGS, lines: [] })).ok).toBe(false);
    expect((await draftFromDocument(read, { ...ARGS, date: "10/12/2026" })).ok).toBe(false);
  });
});

describe("the proposal", () => {
  it("a DRAFT purchase invoice, always asked at high tier, only the catalog's body keys", async () => {
    const d = await draftFromDocument(reader().read, ARGS);
    if (!d.ok) throw new Error("draft");
    const req = purchaseInvoiceRequest(d.draft, "HOUZS");
    expect(req).toMatchObject({ method: "POST", path: "/api/scm/purchase-invoices", company: "HOUZS", minTier: "high" });
    expect(req.body).toEqual({
      asDraft: true,
      supplierId: "sup-1",
      supplierInvoiceRef: "INV-778",
      purchaseOrderId: "po-uuid-1",
      invoiceDate: "2026-12-10",
      notes: "Drafted from a supplier invoice by the AI Connector",
      items: [
        { materialKind: "raw_material", itemCode: "ZZ-FOAM-A", materialName: "ZZTEST foam A", qty: 4, unitPriceSen: 1250 },
        { materialKind: "raw_material", itemCode: "ZZ-FABRIC-B", materialName: "ZZTEST fabric B", qty: 2, unitPriceSen: 100000 },
      ],
    });
    expect(req.title).toContain("RM 2050.00 before tax");
  });

  it("proposes only when everything matched; otherwise nothing reaches propose", async () => {
    const propose = vi.fn(async (_r: RouteWriteRequest): Promise<RouteOut> => ({ text: "{}", isError: false, status: 200, note: "", target: "propose POST /api/scm/purchase-invoices" }));
    const ok = await proposeFromDocument({ read: reader().read, propose, company: null }, ARGS);
    expect(ok.isError).toBe(false);
    expect(propose).toHaveBeenCalledTimes(1);
    const bad = await proposeFromDocument({ read: reader().read, propose, company: null }, { ...ARGS, po_number: "ZZTEST-PO-9999" });
    expect(bad.status).toBe(422);
    expect(JSON.parse(bad.text).proposed).toBe(false);
    expect(propose).toHaveBeenCalledTimes(1);
  });
});

describe("supplier DO -> DRAFT GRN", () => {
  const DO = { kind: "supplier_do", party: "ZZS01", document_no: "DO-5521", date: "2026-12-11", po_number: "ZZTEST-PO-0001", lines: [{ code: "FA-100", qty: 6 }, { description: "ZZTEST fabric B", qty: 5 }] };

  it("needs no price, links every line to its PO line, and asks at high tier", async () => {
    const d = await draftFromDocument(reader().read, DO);
    if (!d.ok) throw new Error("draft");
    expect(d.draft.ready).toBe(true);
    const req = grnRequest(d.draft, "2990");
    expect(req).toMatchObject({ method: "POST", path: "/api/scm/grns", company: "2990", minTier: "high" });
    expect(req.body).toEqual({
      asDraft: true,
      supplierId: "sup-1",
      purchaseOrderId: "po-uuid-1",
      deliveryNoteRef: "DO-5521",
      receivedAt: "2026-12-11",
      notes: "Drafted from a supplier DO by the AI Connector",
      items: [
        { purchaseOrderItemId: "poi-1", materialKind: "raw_material", itemCode: "ZZ-FOAM-A", materialName: "ZZTEST foam A", supplierSku: "FA-100", qtyReceived: 6, qtyAccepted: 6, unitPriceSen: 1200 },
        { purchaseOrderItemId: "poi-2", materialKind: "raw_material", itemCode: "ZZ-FABRIC-B", materialName: "ZZTEST fabric B", supplierSku: undefined, qtyReceived: 5, qtyAccepted: 5, unitPriceSen: 99000 },
      ],
    });
  });

  it("more than is still to receive is a mismatch, and nothing is proposed", async () => {
    const propose = vi.fn(async (_r: RouteWriteRequest): Promise<RouteOut> => ({ text: "{}", isError: false, status: 200, note: "", target: "" }));
    const out = await proposeFromDocument({ read: reader().read, propose, company: null }, { ...DO, lines: [{ code: "FA-100", qty: 7 }] });
    expect(out.status).toBe(422);
    expect(JSON.parse(out.text).draft.unmatched).toEqual(["line 1: ZZ-FOAM-A: 7 delivered but only 6 still to receive on ZZTEST-PO-0001"]);
    expect(propose).not.toHaveBeenCalled();
  });

  it("PO prices hidden from the person: says so plainly instead of pricing the receipt at 0", async () => {
    const hidden = { ...PO, items: PO.items.map(({ unit_price_sen: _p, ...rest }) => rest) };
    const read = async (path: string): Promise<DocRead> => (path.endsWith("ZZTEST-PO-0001") ? { ok: true, status: 200, value: hidden } : { ok: false, status: 404, message: "", note: "" });
    const d = await draftFromDocument(read, DO);
    expect(d.ok && d.draft.ready).toBe(false);
    expect(d.ok && d.draft.unmatched[0]).toBe("line 1: you can't see the prices on ZZTEST-PO-0001, so the receipt cannot be priced: ask someone who can see purchase prices to do this one");
  });

  it("a ready DO goes to propose as the GRN request", async () => {
    const propose = vi.fn(async (_r: RouteWriteRequest): Promise<RouteOut> => ({ text: "{}", isError: false, status: 200, note: "", target: "propose POST /api/scm/grns" }));
    await proposeFromDocument({ read: reader().read, propose, company: null }, DO);
    expect(propose.mock.calls[0]?.[0]).toMatchObject({ path: "/api/scm/grns", minTier: "high" });
  });
});
