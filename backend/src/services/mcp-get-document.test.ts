import { describe, expect, it } from "vitest";
import {
  collectAttachments,
  doPodRefs,
  embedPdf,
  filesListRefs,
  inlineImageRefs,
  pickDocumentHit,
  runGetDocument,
  type DocPdf,
  type FetchedFile,
  type GetDocumentDeps,
} from "./mcp-get-document";

const PDF = new TextEncoder().encode("%PDF-1.3\n% fixture\n");
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

const SEARCH = {
  hits: [
    { type: "purchase_invoice", id: "pi-1", title: "HC-PI-2612-001" },
    { type: "purchase_invoice", id: "pi-2", title: "HC-PI-2612-0011" },
    { type: "supplier", id: "sup-1", title: "Supplier HC-PI" },
  ],
};
const PI_DETAIL = {
  purchaseInvoice: { invoice_number: "HC-PI-2612-001", invoice_date: "2026-12-01", status: "POSTED", total_sen: 160000, supplier: { code: "S-CN01", name: "Example Supplier" } },
  items: [{ item_code: "MDL-039", material_name: "Sofa frame", qty: 2, line_total_sen: 160000 }],
};
const FILES = { files: [{ id: "f2", file_name: "delivery-note.pdf", mime: "application/pdf", size_bytes: 20, sort_no: 2 }, { id: "f1", file_name: "invoice-scan.jpg", mime: "image/jpeg", size_bytes: 8, sort_no: 1 }] };

type Over = { reads?: Record<string, { status: number; value?: unknown }>; files?: Record<string, FetchedFile>; pdf?: DocPdf };

function deps(over: Over = {}): GetDocumentDeps & { stored: string[]; fetched: string[] } {
  const reads: Record<string, { status: number; value?: unknown }> = {
    "/api/search": { status: 200, value: SEARCH },
    "/api/scm/purchase-invoices/pi-1": { status: 200, value: PI_DETAIL },
    "/api/scm/purchase-invoices/pi-1/files": { status: 200, value: FILES },
    ...over.reads,
  };
  const files: Record<string, FetchedFile> = {
    "/api/scm/purchase-invoices/pi-1/files/f1": { status: 200, contentType: "image/jpeg", body: JPEG },
    "/api/scm/purchase-invoices/pi-1/files/f2": { status: 200, contentType: "application/pdf", body: PDF },
    ...over.files,
  };
  const stored: string[] = [];
  const fetched: string[] = [];
  return {
    stored,
    fetched,
    origin: "https://erp.test",
    async read(path) {
      const r = new Map(Object.entries(reads)).get(path);
      if (!r) return { ok: false, status: 404, message: `no fixture ${path}`, note: "missing" };
      return r.status === 200 ? { ok: true, status: 200, value: r.value } : { ok: false, status: r.status, message: "Not available to your role: you do not have permission for this in the ERP.", note: "no permission" };
    },
    async readRaw(path) {
      const r = new Map(Object.entries(reads)).get(path);
      return { status: r?.status ?? 404, value: r?.value ?? null };
    },
    async printout() {
      return { isError: false, text: JSON.stringify({ download: "https://erp.test/api/mcp/export/x" }), note: "" };
    },
    async renderPdf() {
      return over.pdf ?? { ok: true, bytes: PDF, filename: "HC-PI-2612-001-Example Supplier.pdf", pages: 1, download: "https://erp.test/api/mcp/export/pdf1", expiresAt: "2026-12-12T13:15:00.000Z", note: "pdf 1p" };
    },
    async fetchFile(path) {
      fetched.push(path);
      return new Map(Object.entries(files)).get(path) ?? { status: 404, contentType: "application/json", body: new Uint8Array() };
    },
    async store(_bytes, _type, name) {
      stored.push(name);
      return `https://erp.test/api/mcp/export/${stored.length}`;
    },
  };
}

describe("get_document: number to document", () => {
  it("takes only the exact number, never the longer one that starts the same", () => {
    expect(pickDocumentHit(SEARCH, " hc-pi-2612-001 ").hit).toEqual({ type: "purchase_invoice", id: "pi-1", title: "HC-PI-2612-001", subtitle: "" });
    expect(pickDocumentHit(SEARCH, "HC-PI-2612").hit).toBeNull();
    expect(pickDocumentHit(SEARCH, "HC-PI-2612").candidates).toHaveLength(3);
  });

  it("answers not found, with the close matches, when no number is exact", async () => {
    const r = await runGetDocument(deps(), "HC-PI-2612", true);
    expect(r).toMatchObject({ isError: true, status: 404 });
    expect(r.text).toContain("HC-PI-2612-001");
    expect(r.attached).toEqual([]);
  });
});

describe("get_document: the reply", () => {
  it("carries the key data, the PDF as an embedded resource, and the uploaded files", async () => {
    const d = deps();
    const r = await runGetDocument(d, "HC-PI-2612-001", true);
    expect(r.isError).toBe(false);
    const body = JSON.parse(r.text);
    expect(body).toMatchObject({ document: "Purchase invoice HC-PI-2612-001", date: "2026-12-01", status: "POSTED", party: "Example Supplier", amountRM: 1600, lineCount: 1 });
    expect(body.pdf).toMatchObject({ download: "https://erp.test/api/mcp/export/pdf1", embedded: true });
    const [pdf, scan, note] = r.attached;
    expect(pdf).toMatchObject({ type: "resource", resource: { uri: "https://erp.test/api/mcp/export/pdf1", mimeType: "application/pdf" } });
    expect(pdf.type === "resource" && pdf.resource.blob.startsWith("JVBERi0")).toBe(true);
    expect(scan).toMatchObject({ type: "image", mimeType: "image/jpeg" });
    expect(note).toMatchObject({ type: "resource", resource: { mimeType: "application/pdf" } });
    expect(body.attachments.map((f: { name: string }) => f.name)).toEqual(["invoice-scan.jpg", "delivery-note.pdf"]);
    expect(body.attachments.every((f: { downloadUrl: string | null }) => f.downloadUrl?.startsWith("https://erp.test/api/mcp/export/"))).toBe(true);
  });

  it("attaches no files when attachments is false", async () => {
    const d = deps();
    const r = await runGetDocument(d, "HC-PI-2612-001", false);
    expect(r.attached).toHaveLength(1);
    expect(d.fetched).toEqual([]);
    expect(JSON.parse(r.text).attachments).toBeUndefined();
  });

  it("keeps a PDF over the cap as a link only, and says so", () => {
    const big = new Uint8Array(1024);
    const e = embedPdf(big, "https://erp.test/x", 512);
    expect(e.item).toBeNull();
    expect(e.note).toContain("use the download link");
    expect(embedPdf(PDF, "https://erp.test/x", 512).item?.resource.blob.startsWith("JVBERi0")).toBe(true);
  });
});

describe("get_document: permission", () => {
  it("a document the person cannot open gives no data, no PDF and no files", async () => {
    const d = deps({ reads: { "/api/scm/purchase-invoices/pi-1": { status: 403 } } });
    const r = await runGetDocument(d, "HC-PI-2612-001", true);
    expect(r).toMatchObject({ isError: true, status: 403, note: "no permission", attached: [] });
    expect(r.text).not.toContain("Example Supplier");
    expect(d.fetched).toEqual([]);
  });

  it("a PDF read the person is refused stops the reply", async () => {
    const r = await runGetDocument(deps({ pdf: { ok: false, refused: true, status: 403, message: "Not available to your role", note: "no permission" } }), "HC-PI-2612-001", true);
    expect(r).toMatchObject({ isError: true, status: 403, attached: [] });
  });

  it("a file route that answers 403 lists the file as no permission, with nothing attached for it", async () => {
    const d = deps({ files: { "/api/scm/purchase-invoices/pi-1/files/f2": { status: 403, contentType: "application/json", body: new Uint8Array() } } });
    const body = JSON.parse((await runGetDocument(d, "HC-PI-2612-001", true)).text);
    expect(body.attachments.find((f: { name: string }) => f.name === "delivery-note.pdf")).toMatchObject({ downloadUrl: null, embedded: false, note: "no permission" });
    expect(d.stored).not.toContain("delivery-note.pdf");
  });

  it("a file list the person may not read says so instead of claiming there are none", async () => {
    const body = JSON.parse((await runGetDocument(deps({ reads: { "/api/scm/purchase-invoices/pi-1/files": { status: 403 } } }), "HC-PI-2612-001", true)).text);
    expect(body.attachments).toEqual([]);
    expect(body.attachmentsError).toBe("no permission to the files");
  });
});

describe("get_document: the per-reply file cap", () => {
  const refs = Array.from({ length: 5 }, (_, i) => ({ name: `p${i}.jpg`, mimeType: "image/jpeg", size: null, path: `/f/${i}`, probe: false }));
  const fetchFile = async (): Promise<FetchedFile> => ({ status: 200, contentType: "image/jpeg", body: new Uint8Array(100) });
  const store = async (_b: Uint8Array, _t: string, name: string) => `https://erp.test/x/${name}`;

  it("attaches at most the file count, the rest as links, and counts what was left out", async () => {
    const r = await collectAttachments(refs, fetchFile, store, "https://erp.test/page", { files: 2, bytes: 10_000, linkBytes: 10_000 });
    expect(r.items).toHaveLength(2);
    expect(r.leftOut).toBe(3);
    expect(r.listed.filter((f) => f.embedded)).toHaveLength(2);
    expect(r.listed.every((f) => f.downloadUrl?.startsWith("https://erp.test/x/"))).toBe(true);
  });

  it("stops attaching at the byte cap, and past the read budget points to the ERP page", async () => {
    const r = await collectAttachments(refs, fetchFile, store, "https://erp.test/page", { files: 10, bytes: 250, linkBytes: 350 });
    expect(r.items).toHaveLength(2);
    expect(r.listed.slice(3).every((f) => f.downloadUrl === "https://erp.test/page")).toBe(true);
    expect(r.leftOut).toBe(3);
  });
});

describe("get_document: where each page keeps its files", () => {
  it("reads the doc-files list in the page's order", () => {
    expect(filesListRefs("/api/scm/grns/g-1", FILES).map((f) => f.path)).toEqual(["/api/scm/grns/g-1/files/f1", "/api/scm/grns/g-1/files/f2"]);
  });

  it("asks a delivery order for each POD photo it records, and probes once for a legacy single photo", () => {
    expect(doPodRefs("/api/scm/delivery-orders-mfg/do-1", { deliveryOrder: { pod_photo_keys: ["a", "b"] } }).map((f) => f.path)).toEqual([
      "/api/scm/delivery-orders-mfg/do-1/pod-photo/0",
      "/api/scm/delivery-orders-mfg/do-1/pod-photo/1",
    ]);
    expect(doPodRefs("/api/scm/delivery-orders-mfg/do-1", { deliveryOrder: {} })).toEqual([expect.objectContaining({ probe: true })]);
  });
});

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("get_document: records that are not documents", () => {
  it("a product code returns the product and its gallery as images", async () => {
    const d = deps({
      reads: {
        "/api/search": { status: 200, value: { hits: [{ type: "product", id: "MDL-039", title: "MDL-039 · Milano sofa" }] } },
        "/api/scm/mfg-products": { status: 200, value: { products: [{ id: "p-1", code: "MDL-039", name: "Milano sofa", model_id: "m-1", category: "SOFA" }] } },
        "/api/scm/product-models/m-1/photos": { status: 200, value: { photos: [{ url: "/api/scm/product-models/m-1/photo-gallery/a.jpg", is_primary: true }, { url: "/api/scm/product-models/m-1/photo-gallery/b.jpg" }] } },
      },
      files: {
        "/api/scm/product-models/m-1/photo-gallery/a.jpg": { status: 200, contentType: "image/jpeg", body: JPEG },
        "/api/scm/product-models/m-1/photo-gallery/b.jpg": { status: 200, contentType: "image/jpeg", body: JPEG },
      },
    });
    const r = await runGetDocument(d, "mdl-039", true);
    expect(r.isError).toBe(false);
    expect(JSON.parse(r.text)).toMatchObject({ record: "Product MDL-039", name: "Milano sofa", page: "https://erp.test/scm/products?focus=MDL-039" });
    expect(r.attached.map((a) => a.type)).toEqual(["image", "image"]);
  });

  it("a product whose photos the person may not read says so, with nothing attached", async () => {
    const d = deps({
      reads: {
        "/api/search": { status: 200, value: { hits: [{ type: "product", id: "MDL-039", title: "MDL-039 · Milano sofa" }] } },
        "/api/scm/mfg-products": { status: 200, value: { products: [{ code: "MDL-039", model_id: "m-1" }] } },
        "/api/scm/product-models/m-1/photos": { status: 403 },
      },
    });
    const r = await runGetDocument(d, "Milano sofa", true);
    expect(JSON.parse(r.text).attachmentsError).toBe("no permission to the photos");
    expect(r.attached).toEqual([]);
  });

  it("a member of staff needs the Team list permission, as the Team page does", async () => {
    const reads = { "/api/search": { status: 200, value: { hits: [{ type: "user", id: "7", title: "Tan Dai Wen" }] } }, "/api/users": { status: 403 } };
    const d = deps({ reads });
    const r = await runGetDocument(d, "Tan Dai Wen", true);
    expect(r).toMatchObject({ isError: true, status: 403, attached: [] });
    expect(d.fetched).toEqual([]);
  });

  it("a member of staff the person may see comes with their picture, and no picture is not an error", async () => {
    const reads = { "/api/search": { status: 200, value: { hits: [{ type: "user", id: "7", title: "Tan Dai Wen" }] } }, "/api/users": { status: 200, value: { users: [{ id: 7, name: "Tan Dai Wen", role_name: "Sales" }] } } };
    const withPic = await runGetDocument(deps({ reads, files: { "/api/users/7/profile-pic": { status: 200, contentType: "image/png", body: JPEG } } }), "tan dai wen", true);
    expect(withPic.attached).toEqual([expect.objectContaining({ type: "image", mimeType: "image/png" })]);
    const noPic = await runGetDocument(deps({ reads }), "Tan Dai Wen", true);
    expect(noPic.isError).toBe(false);
    expect(JSON.parse(noPic.text).attachments).toEqual([]);
  });
});

describe("get_document: images kept on the record and files of every type", () => {
  it("a signature stored as a data URL comes back as an image", () => {
    const refs = inlineImageRefs({ deliveryOrder: { signature_data: `data:image/png;base64,${PNG_B64}`, notes: "data:text/plain;base64,aGk=" } });
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ name: "signature data", mimeType: "image/png" });
    expect(refs[0].inline?.body.byteLength).toBeGreaterThan(0);
  });

  it("a delivery order returns its customer signature and POD photos", async () => {
    const d = deps({
      reads: {
        "/api/search": { status: 200, value: { hits: [{ type: "delivery_order", id: "do-1", title: "HC-DO-2612-001" }] } },
        "/api/scm/delivery-orders-mfg/do-1": { status: 200, value: { deliveryOrder: { do_number: "HC-DO-2612-001", signature_data: `data:image/png;base64,${PNG_B64}`, pod_photo_keys: ["k1"] }, items: [] } },
      },
      files: { "/api/scm/delivery-orders-mfg/do-1/pod-photo/0": { status: 200, contentType: "image/jpeg", body: JPEG } },
    });
    const r = await runGetDocument(d, "HC-DO-2612-001", true);
    expect(r.attached.map((a) => a.type)).toEqual(["resource", "image", "image"]);
    expect(JSON.parse(r.text).attachments.map((f: { name: string }) => f.name)).toEqual(["signature data", "POD photo 1"]);
  });

  it("a video is a file with its own type, never dressed up as an image", async () => {
    const refs = [{ name: "unboxing.mp4", mimeType: "video/mp4", size: null, path: "/v", probe: false }];
    const r = await collectAttachments(refs, async () => ({ status: 200, contentType: "video/mp4", body: new Uint8Array(64) }), async () => "https://erp.test/x/v", "https://erp.test/page");
    expect(r.items).toEqual([expect.objectContaining({ type: "resource", resource: expect.objectContaining({ mimeType: "video/mp4", uri: "https://erp.test/x/v" }) })]);
  });

  it("a supplier opens with its data and says it keeps no files", async () => {
    const d = deps({
      reads: {
        "/api/search": { status: 200, value: { hits: [{ type: "supplier", id: "s-1", title: "S-CN01 · Example Supplier" }] } },
        "/api/scm/suppliers/s-1": { status: 200, value: { supplier: { code: "S-CN01", name: "Example Supplier", status: "ACTIVE" } } },
      },
    });
    const r = await runGetDocument(d, "S-CN01", true);
    expect(r.isError).toBe(false);
    expect(JSON.parse(r.text)).toMatchObject({ party: "Example Supplier", attachments: [] });
  });
});

describe("get_document: a sales order's uploaded originals", () => {
  const SO = "HC-SO-2611-011";
  const reads = {
    "/api/search": { status: 200, value: { hits: [{ type: "sales_order", id: SO, title: SO }] } },
    [`/api/scm/mfg-sales-orders/${SO}`]: { status: 200, value: { salesOrder: { doc_no: SO, debtor_name: "Example Customer", status: "CONFIRMED" }, items: [] } },
    [`/api/scm/scan-files/so/doc/${SO}`]: { status: 200, value: { files: [{ id: "sc-1", mime: "application/pdf", size_bytes: 20 }] } },
  };

  it("returns the customer-signed order scan from the SO page's View original route, and the payment slip", async () => {
    const d = deps({
      reads,
      files: {
        "/api/scm/scan-files/so/sc-1/content": { status: 200, contentType: "application/pdf", body: PDF },
        [`/api/scm/mfg-sales-orders/${SO}/slip-url`]: { status: 200, contentType: "image/jpeg", body: JPEG },
      },
    });
    const r = await runGetDocument(d, SO, true);
    expect(r.isError).toBe(false);
    const body = JSON.parse(r.text);
    expect(body.attachments.map((f: { name: string; embedded: boolean }) => [f.name, f.embedded])).toEqual([["Original order (scan)", true], ["Payment slip", true]]);
    expect(r.attached).toEqual([
      expect.objectContaining({ type: "resource", resource: expect.objectContaining({ mimeType: "application/pdf" }) }),
      expect.objectContaining({ type: "resource", resource: expect.objectContaining({ mimeType: "application/pdf" }) }),
      expect.objectContaining({ type: "image", mimeType: "image/jpeg" }),
    ]);
    expect(d.fetched).toContain("/api/scm/scan-files/so/sc-1/content");
  });

  it("an order with no slip is not an error, and a refused scan list says so", async () => {
    const d = deps({ reads: { ...reads, [`/api/scm/scan-files/so/doc/${SO}`]: { status: 403 } }, files: { [`/api/scm/mfg-sales-orders/${SO}/slip-url`]: { status: 400, contentType: "application/json", body: new Uint8Array() } } });
    const body = JSON.parse((await runGetDocument(d, SO, true)).text);
    expect(body.attachments).toEqual([]);
    expect(body.attachmentsError).toBe("no permission to the original scans");
  });
});

describe("get_document: photos uploaded on order lines", () => {
  it("a purchase order returns each line's photos through the PO page's photo route", async () => {
    const d = deps({
      reads: {
        "/api/search": { status: 200, value: { hits: [{ type: "purchase_order", id: "po-1", title: "HC-PO-2612-004" }] } },
        "/api/scm/mfg-purchase-orders/po-1": { status: 200, value: { purchaseOrder: { po_number: "HC-PO-2612-004" }, items: [{ id: "it-1", item_code: "MDL-039", photo_urls: ["so-item-photos/a.jpg"] }, { id: "it-2", item_code: "MDL-040" }] } },
      },
      files: { "/api/scm/mfg-purchase-orders/po-1/items/it-1/photos/so-item-photos%2Fa.jpg": { status: 200, contentType: "image/jpeg", body: JPEG } },
    });
    const r = await runGetDocument(d, "HC-PO-2612-004", true);
    expect(JSON.parse(r.text).attachments).toEqual([expect.objectContaining({ name: "MDL-039 photo 1", embedded: true })]);
    expect(r.attached.at(-1)).toMatchObject({ type: "image" });
  });
});
