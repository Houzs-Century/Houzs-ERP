import { describe, expect, it } from "vitest";
import {
  doPodRefs,
  embedPdf,
  FILE_EMBED_MAX_BYTES,
  filesListRefs,
  inlineImageRefs,
  parseFileId,
  pickDocumentHit,
  runGetDocument,
  runGetFile,
  type DocPdf,
  type FetchedFile,
  type GetDocumentDeps,
} from "./mcp-get-document";

const PDF = new TextEncoder().encode("%PDF-1.3\n% fixture\n");
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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
const FILES = { files: [{ id: "f2", file_name: "delivery-note.pdf", mime: "application/pdf", size_bytes: 20480, sort_no: 2 }, { id: "f1", file_name: "invoice-scan.jpg", mime: "image/jpeg", size_bytes: 8, sort_no: 1 }] };

type Read = { status: number; value?: unknown };
type Over = { reads?: Record<string, Read>; raw?: Record<string, Read>; files?: Record<string, FetchedFile>; pdf?: DocPdf };

function deps(over: Over = {}): GetDocumentDeps & { stored: string[]; fetched: string[] } {
  const reads = new Map(Object.entries({
    "/api/search": { status: 200, value: SEARCH },
    "/api/scm/purchase-invoices/pi-1": { status: 200, value: PI_DETAIL },
    "/api/scm/purchase-invoices/pi-1/files": { status: 200, value: FILES },
    ...over.reads,
  } as Record<string, Read>));
  const raw = new Map(Object.entries(over.raw ?? {}));
  const files = new Map(Object.entries({
    "/api/scm/purchase-invoices/pi-1/files/f1": { status: 200, contentType: "image/jpeg", body: JPEG },
    "/api/scm/purchase-invoices/pi-1/files/f2": { status: 200, contentType: "application/pdf", body: PDF },
    ...over.files,
  } as Record<string, FetchedFile>));
  const stored: string[] = [];
  const fetched: string[] = [];
  return {
    stored,
    fetched,
    origin: "https://erp.test",
    async read(path) {
      const r = reads.get(path);
      if (!r) return { ok: false, status: 404, message: `no fixture ${path}`, note: "missing" };
      return r.status === 200 ? { ok: true, status: 200, value: r.value } : { ok: false, status: r.status, message: "Not available to your role: you do not have permission for this in the ERP.", note: "no permission" };
    },
    async readRaw(path) {
      const r = raw.get(path) ?? reads.get(path);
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
      return files.get(path) ?? { status: 404, contentType: "application/json", body: new Uint8Array() };
    },
    async store(_bytes, _type, name) {
      stored.push(name);
      return `https://erp.test/api/mcp/export/${stored.length}`;
    },
  };
}

type Listed = { fileId: string; name: string; mimeType: string | null; sizeKB: number | null };
const listOf = (text: string): Listed[] => (JSON.parse(text) as { files: Listed[] }).files;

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

describe("get_document: data, the PDF and a LIST of files, no file bytes", () => {
  it("embeds the PDF and lists the uploads as {fileId, name, mimeType, sizeKB} without reading them", async () => {
    const d = deps();
    const r = await runGetDocument(d, "HC-PI-2612-001", true);
    expect(r.isError).toBe(false);
    const body = JSON.parse(r.text);
    expect(body).toMatchObject({ document: "Purchase invoice HC-PI-2612-001", date: "2026-12-01", status: "POSTED", party: "Example Supplier", amountRM: 1600, lineCount: 1 });
    expect(body.pdf).toMatchObject({ download: "https://erp.test/api/mcp/export/pdf1", embedded: true });
    expect(r.attached).toHaveLength(1);
    const [pdf] = r.attached;
    expect(pdf).toMatchObject({ type: "resource", resource: { uri: "https://erp.test/api/mcp/export/pdf1", mimeType: "application/pdf" } });
    expect(pdf.type === "resource" && pdf.resource.blob.startsWith("JVBERi0")).toBe(true);
    expect(listOf(r.text)).toEqual([
      { fileId: "purchase_invoice:pi-1:file/f1", name: "invoice-scan.jpg", mimeType: "image/jpeg", sizeKB: 1 },
      { fileId: "purchase_invoice:pi-1:file/f2", name: "delivery-note.pdf", mimeType: "application/pdf", sizeKB: 20 },
    ]);
    expect(d.fetched).toEqual([]);
    expect(d.stored).toEqual([]);
  });

  it("lists no files when attachments is false", async () => {
    const r = await runGetDocument(deps(), "HC-PI-2612-001", false);
    expect(JSON.parse(r.text).files).toBeUndefined();
  });

  it("keeps a PDF over the cap as a link only, and says so", () => {
    const e = embedPdf(new Uint8Array(1024), "https://erp.test/x", 512);
    expect(e.item).toBeNull();
    expect(e.note).toContain("use the download link");
  });

  it("a document the person cannot open gives no data, no PDF and no list", async () => {
    const d = deps({ reads: { "/api/scm/purchase-invoices/pi-1": { status: 403 } } });
    const r = await runGetDocument(d, "HC-PI-2612-001", true);
    expect(r).toMatchObject({ isError: true, status: 403, note: "no permission", attached: [] });
    expect(r.text).not.toContain("Example Supplier");
  });

  it("a file list the person may not read says so instead of claiming there are none", async () => {
    const body = JSON.parse((await runGetDocument(deps({ reads: { "/api/scm/purchase-invoices/pi-1/files": { status: 403 } } }), "HC-PI-2612-001", true)).text);
    expect(body.files).toEqual([]);
    expect(body.filesError).toBe("no permission to the files");
  });
});

describe("get_document: where each page keeps its files", () => {
  const SO = "HC-SO-2611-011";
  const soReads = {
    "/api/search": { status: 200, value: { hits: [{ type: "sales_order", id: SO, title: SO }] } },
    [`/api/scm/mfg-sales-orders/${SO}`]: { status: 200, value: { salesOrder: { doc_no: SO, debtor_name: "Example Customer", slip_key: "slips/1.jpg" }, items: [{ id: "it-1", item_code: "MDL-039", photo_urls: ["so-item-photos/a.jpg"] }] } },
    [`/api/scm/scan-files/so/doc/${SO}`]: { status: 200, value: { files: [{ id: "sc-1", mime: "application/pdf", size_bytes: 2048 }] } },
  };

  it("a sales order lists its original order scan, line photos and payment slip", async () => {
    const r = await runGetDocument(deps({ reads: soReads }), SO, true);
    expect(listOf(r.text).map((f) => [f.fileId, f.name])).toEqual([
      [`sales_order:${SO}:scan/sc-1`, "Original order (scan)"],
      [`sales_order:${SO}:line/it-1/so-item-photos/a.jpg`, "MDL-039 photo 1"],
      [`sales_order:${SO}:slip`, "Payment slip"],
    ]);
  });

  it("a delivery order lists its stored signature and POD photos (counted from the unredacted row)", async () => {
    const detail = { deliveryOrder: { do_number: "HC-DO-2612-001", signature_data: `data:image/png;base64,${PNG_B64}` }, items: [] };
    const d = deps({
      reads: { "/api/search": { status: 200, value: { hits: [{ type: "delivery_order", id: "do-1", title: "HC-DO-2612-001" }] } }, "/api/scm/delivery-orders-mfg/do-1": { status: 200, value: detail } },
      raw: { "/api/scm/delivery-orders-mfg/do-1": { status: 200, value: { deliveryOrder: { pod_r2_key: "pod/legacy.jpg" } } } },
    });
    expect(listOf((await runGetDocument(d, "HC-DO-2612-001", true)).text).map((f) => f.fileId)).toEqual(["delivery_order:do-1:inline/0", "delivery_order:do-1:pod/0"]);
  });

  it("reads the doc-files list in the page's order and finds data-URL images on the record", () => {
    expect(filesListRefs("/api/scm/grns/g-1", FILES).map((f) => f.path)).toEqual(["/api/scm/grns/g-1/files/f1", "/api/scm/grns/g-1/files/f2"]);
    expect(doPodRefs("/x", { d: { pod_photo_keys: ["a", "b"] } }).map((f) => f.key)).toEqual(["pod/0", "pod/1"]);
    const refs = inlineImageRefs({ deliveryOrder: { signature_data: `data:image/png;base64,${PNG_B64}`, notes: "data:text/plain;base64,aGk=" } });
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ name: "signature data", mimeType: "image/png" });
  });

  it("a product lists its gallery; a member of staff needs the Team list permission", async () => {
    const product = await runGetDocument(deps({
      reads: {
        "/api/search": { status: 200, value: { hits: [{ type: "product", id: "MDL-039", title: "MDL-039 · Milano sofa" }] } },
        "/api/scm/mfg-products": { status: 200, value: { products: [{ code: "MDL-039", name: "Milano sofa", model_id: "m-1" }] } },
        "/api/scm/product-models/m-1/photos": { status: 200, value: { photos: [{ id: "ph-1", url: "/api/scm/product-models/m-1/photo-gallery/a.jpg", is_primary: true }] } },
      },
    }), "Milano sofa", true);
    expect(listOf(product.text)).toEqual([{ fileId: "product:MDL-039:photo/ph-1", name: "MDL-039 photo 1 (main)", mimeType: null, sizeKB: null }]);
    const staff = await runGetDocument(deps({ reads: { "/api/search": { status: 200, value: { hits: [{ type: "user", id: "7", title: "Tan Dai Wen" }] } }, "/api/users": { status: 403 } } }), "Tan Dai Wen", true);
    expect(staff).toMatchObject({ isError: true, status: 403 });
  });
});

describe("get_file: one file, re-checked against its record every time", () => {
  it("serves a listed image as an MCP image, with a download link", async () => {
    const d = deps();
    const r = await runGetFile(d, "purchase_invoice:pi-1:file/f1");
    expect(r.isError).toBe(false);
    expect(r.attached).toEqual([{ type: "image", data: expect.any(String), mimeType: "image/jpeg" }]);
    expect(JSON.parse(r.text)).toMatchObject({ name: "invoice-scan.jpg", download: "https://erp.test/api/mcp/export/1", embedded: true });
    expect(d.fetched).toEqual(["/api/scm/purchase-invoices/pi-1/files/f1"]);
  });

  it("serves a PDF or a video as an embedded resource with its real type", async () => {
    const pdf = await runGetFile(deps(), "purchase_invoice:pi-1:file/f2");
    expect(pdf.attached).toEqual([expect.objectContaining({ type: "resource", resource: expect.objectContaining({ mimeType: "application/pdf", uri: "https://erp.test/api/mcp/export/1" }) })]);
    const video = await runGetFile(deps({ files: { "/api/scm/purchase-invoices/pi-1/files/f2": { status: 200, contentType: "video/mp4", body: new Uint8Array(64) } } }), "purchase_invoice:pi-1:file/f2");
    expect(video.attached).toEqual([expect.objectContaining({ type: "resource", resource: expect.objectContaining({ mimeType: "video/mp4" }) })]);
  });

  it("a sales order's original upload is served through the SO page's View original route", async () => {
    const SO = "HC-SO-2611-011";
    const d = deps({
      reads: {
        [`/api/scm/mfg-sales-orders/${SO}`]: { status: 200, value: { salesOrder: { doc_no: SO }, items: [] } },
        [`/api/scm/scan-files/so/doc/${SO}`]: { status: 200, value: { files: [{ id: "sc-1", mime: "application/pdf", size_bytes: 20 }] } },
      },
      files: { "/api/scm/scan-files/so/sc-1/content": { status: 200, contentType: "application/pdf", body: PDF } },
    });
    const r = await runGetFile(d, `sales_order:${SO}:scan/sc-1`);
    expect(r.attached).toEqual([expect.objectContaining({ type: "resource", resource: expect.objectContaining({ mimeType: "application/pdf" }) })]);
    expect(d.fetched).toEqual(["/api/scm/scan-files/so/sc-1/content"]);
  });

  it("a signature stored on the record is served from the record itself", async () => {
    const d = deps({ reads: { "/api/scm/delivery-orders-mfg/do-1": { status: 200, value: { deliveryOrder: { signature_data: `data:image/png;base64,${PNG_B64}` } } } }, raw: { "/api/scm/delivery-orders-mfg/do-1": { status: 200, value: { deliveryOrder: {} } } } });
    const r = await runGetFile(d, "delivery_order:do-1:inline/0");
    expect(r.attached).toEqual([expect.objectContaining({ type: "image", mimeType: "image/png" })]);
    expect(d.fetched).toEqual([]);
  });

  it("403 when the owning record read is refused: nothing is fetched", async () => {
    const d = deps({ reads: { "/api/scm/purchase-invoices/pi-1": { status: 403 } } });
    const r = await runGetFile(d, "purchase_invoice:pi-1:file/f1");
    expect(r).toMatchObject({ isError: true, status: 403, attached: [] });
    expect(d.fetched).toEqual([]);
  });

  it("refuses a file id that is not in the record's current list, even with a real route behind it", async () => {
    const d = deps({ files: { "/api/scm/purchase-invoices/pi-1/files/f9": { status: 200, contentType: "image/jpeg", body: JPEG } } });
    const r = await runGetFile(d, "purchase_invoice:pi-1:file/f9");
    expect(r).toMatchObject({ isError: true, status: 404, note: "not listed", attached: [] });
    expect(d.fetched).toEqual([]);
  });

  it("a file route that answers 403 is no permission", async () => {
    const r = await runGetFile(deps({ files: { "/api/scm/purchase-invoices/pi-1/files/f2": { status: 403, contentType: "application/json", body: new Uint8Array() } } }), "purchase_invoice:pi-1:file/f2");
    expect(r).toMatchObject({ isError: true, status: 403, note: "no permission" });
  });

  it("over the size cap the file is a link only", async () => {
    const big = new Uint8Array(FILE_EMBED_MAX_BYTES + 1);
    const r = await runGetFile(deps({ files: { "/api/scm/purchase-invoices/pi-1/files/f2": { status: 200, contentType: "video/mp4", body: big } } }), "purchase_invoice:pi-1:file/f2");
    expect(r.attached).toEqual([]);
    expect(JSON.parse(r.text)).toMatchObject({ embedded: false, download: "https://erp.test/api/mcp/export/1" });
  });

  it("parses the owning record out of the id, and rejects a malformed one", async () => {
    expect(parseFileId("sales_order:HC-SO-1:line/it-1/so-item-photos/a.jpg")).toEqual({ type: "sales_order", id: "HC-SO-1", key: "line/it-1/so-item-photos/a.jpg" });
    expect(parseFileId("nonsense")).toBeNull();
    expect(await runGetFile(deps(), "purchase_invoice:pi-1:")).toMatchObject({ isError: true, status: 400 });
  });
});
