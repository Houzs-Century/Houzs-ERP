import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { searchPattern } from "../routes/search";
import { venueMatch } from "../scm/lib/venue-match";
import { gapsSinceOf } from "../scm/routes/logistic-overview";
import { pickDateAmount } from "./mcp-actions";
import { assrCustomerCopyPdf } from "./mcp-assr-pdf";
import { fillFileFacts, mimeFromName, type FetchedFile, type FileRef } from "./mcp-get-document";
import { resolveWindow, summariseSales } from "./mcp-quick";
import { codeStem, narrowByCode, outletLink } from "./mcp-round4-shape";

describe("owner 2026-12-14: Houzs / 2990 connector fixes", () => {
  it("1. the service case printout is a real PDF (Customer Copy), not HTML", async () => {
    const pdf = assrCustomerCopyPdf(
      { case: { assr_no: "ASSR/2612-037", stage: "pending_inspection", customer_name: "Example Customer", phone: "0123456789", complaint_issue: "Torn seat", complained_date: "2026-12-02" }, items: [{ item_code: "9028-2A(LHF)", item_description: "Sofa", qty: 1 }] },
      "2026-12-14 10:00",
    );
    expect(new TextDecoder().decode(pdf.bytes.slice(0, 5))).toBe("%PDF-");
    expect(pdf.filename).toBe("ASSR-2612-037-customer-copy.pdf");
    expect((await PDFDocument.load(pdf.bytes)).getPageCount()).toBe(pdf.pages);
  });

  it("2. a code with parentheses is searchable: the brackets become one-character wildcards, never dropped", () => {
    expect(searchPattern("9028-2A(LHF)", true)).toBe("%9028-2A_LHF_%");
    expect(searchPattern("9028-2A(LHF)")).toBe("%9028-2A(LHF)%");
    expect(searchPattern("()", true)).toBeNull();
    expect(codeStem("9028-2A(LHF)")).toBe("9028-2A");
    expect(codeStem("9028-2A")).toBeNull();
    const wide = { products: [{ item_code: "9028-2A (LHF)" }, { item_code: "9028-2A (RHF)" }, { item_code: "9028-2A" }] };
    expect((narrowByCode(wide, "9028-2A(LHF)") as { products: { item_code: string }[] }).products.map((p) => p.item_code)).toEqual(["9028-2A (LHF)"]);
  });

  it("3. document_flow amounts: an SO's local total, a DO's line total", () => {
    expect(pickDateAmount({ salesOrder: { doc_no: "HC-SO-012790", so_date: "2026-11-02", local_total_sen: 430000 }, items: [] }).amountRM).toBe(4300);
    expect(pickDateAmount({ deliveryOrder: { do_number: "HC-DO-2612-265", do_date: "2026-12-03" }, items: [{ line_total_sen: 250000 }, { line_total_sen: 50050 }] }).amountRM).toBe(3000.5);
    expect(pickDateAmount({ deliveryOrder: { do_number: "X" }, items: [{ line_total_sen: 100 }, { qty: 1 }] }).amountRM).toBeNull();
  });

  it("4. sales_summary byShowroom merges an outlet typed in another case; the outlet link filters on it", () => {
    const w = resolveWindow({ period: "2026-12" }, "2026-12-14")!;
    const rows = [
      { venue: "PENANG WATERFRONT CONVENTION CENTRE", amount_sen: 100000, so_date: "2026-12-02" },
      { venue: "Penang Waterfront Convention Centre", amount_sen: 50000, so_date: "2026-12-03" },
    ];
    const s = summariseSales(w, { rows }, { rows: [] }, null, "2026-12");
    const penang = s.byShowroom.filter((g) => g.name.toUpperCase().startsWith("PENANG"));
    expect(penang).toEqual([{ name: "PENANG WATERFRONT CONVENTION CENTRE", orders: 2, salesRm: 1500 }]);
    expect(outletLink("https://erp.test", { from: "2026-12-01", to: "2026-12-14" }, ["PENANG WATERFRONT CONVENTION CENTRE", "Penang Waterfront Convention Centre"])).toContain("venue=PENANG+WATERFRONT+CONVENTION+CENTRE");
    expect(venueMatch(" Penang_50%\\ ")).toBe("Penang\\_50\\%\\\\");
  });

  it("6. the Logistic Overview's process gaps take an optional start day", () => {
    expect(gapsSinceOf("2026-12-01")).toBe("2026-12-01");
    expect(gapsSinceOf("2026-13-45")).toBeNull();
    expect(gapsSinceOf(undefined)).toBeNull();
  });

  it("12. file lists fill a missing type and size, read as the person, never opening a kept scan", async () => {
    const refs: FileRef[] = [
      { key: "pod/0", name: "POD photo 1", mimeType: null, size: null, path: "/api/scm/delivery-orders-mfg/d1/pod-photo/0" },
      { key: "assr/7", name: "seat.jpg", mimeType: "image/jpeg", size: null, path: "/api/assr/attachments/assr/7.jpg" },
      { key: "scan/9", name: "Original order (scan)", mimeType: "application/pdf", size: 2048, path: "/api/scm/scan-files/so/9/content" },
      { key: "slip", name: "Payment slip", mimeType: null, size: null, path: "/api/x/slip-url" },
    ];
    const fetched: string[] = [];
    const files: Record<string, FetchedFile> = {
      "/api/scm/delivery-orders-mfg/d1/pod-photo/0": { status: 200, contentType: "image/jpeg", body: new Uint8Array(3000) },
      "/api/assr/attachments/assr/7.jpg": { status: 200, contentType: "image/jpeg", body: new Uint8Array(5000) },
      "/api/x/slip-url": { status: 403, contentType: "", body: new Uint8Array() },
    };
    const out = await fillFileFacts({ fetchFile: async (p) => (fetched.push(p), files[p]) }, refs);
    expect(out.map((r) => [r.mimeType, r.size])).toEqual([["image/jpeg", 3000], ["image/jpeg", 5000], ["application/pdf", 2048], [null, null]]);
    expect(fetched).not.toContain("/api/scm/scan-files/so/9/content");
    expect(mimeFromName("photo.PNG")).toBe("image/png");
  });
});
