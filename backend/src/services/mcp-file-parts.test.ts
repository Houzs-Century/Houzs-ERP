import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { FILE_MAX_BYTES, filePart, fileUri, PART_MAX_BYTES, partArg, safeFileName, type FileInput, type FilePart } from "./mcp-file-parts";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
function fromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}
function patterned(size: number): Uint8Array {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) out[i] = (i * 31) % 253;
  return out;
}
const SLOW = 60_000;
const input = (over: Partial<FileInput>): FileInput => ({ bytes: new Uint8Array(8), fileName: "f.bin", mimeType: "application/octet-stream", uriKind: "grn", uriId: "g-1", part: 1, callFor: (k) => `get_file {id: "x", part: ${k}}`, ...over });
const blobOf = (r: FilePart): Uint8Array => (r.ok && r.item.type === "resource" ? fromB64(r.item.resource.blob) : new Uint8Array());
const noUrl = (r: FilePart): void => expect(JSON.stringify(r)).not.toMatch(/https?:\/\//);

async function manyPagePdf(pages: number, bytesPerPage: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) {
    const page = doc.addPage([200, 200]);
    const filler = new TextEncoder().encode(`% page ${i + 1}\n${"%".padEnd(bytesPerPage, String.fromCharCode(97 + (i % 26)))}\n`);
    page.node.addContentStream(doc.context.register(doc.context.stream(filler)));
  }
  return doc.save();
}

describe("filePart: the file itself in the reply, never a link", () => {
  it("a small image is an MCP image item", async () => {
    const png = fromB64(PNG_B64);
    const r = await filePart(input({ bytes: png, fileName: "pod.png", mimeType: "image/png" }));
    expect(r).toMatchObject({ ok: true, meta: { fileName: "pod.png", mimeType: "image/png", size: png.byteLength, parts: 1, part: 1 }, item: { type: "image", data: PNG_B64, mimeType: "image/png" } });
    noUrl(r);
  });

  it("a small PDF and a small xlsx are resources carrying the bytes, under a stable non-secret uri", async () => {
    const pdf = await manyPagePdf(2, 100);
    const p = await filePart(input({ bytes: pdf, fileName: "HC-GRN-1.pdf", mimeType: "application/pdf" }));
    expect(p).toMatchObject({ ok: true, item: { type: "resource", resource: { uri: "houzs-file://grn/g-1/HC-GRN-1.pdf", mimeType: "application/pdf" } } });
    expect(sameBytes(blobOf(p), pdf)).toBe(true);
    const x = await filePart(input({ bytes: new Uint8Array([0x50, 0x4b, 3, 4]), fileName: "list.xlsx", mimeType: XLSX }));
    expect(x).toMatchObject({ ok: true, item: { type: "resource", resource: { mimeType: XLSX } } });
    noUrl(p);
    noUrl(x);
    expect(fileUri("so", "HC SO/1", "a b.pdf")).toBe("houzs-file://so/HC-SO-1/a-b.pdf");
  });

  it("a 25 MB PDF of many pages comes as whole PDFs by pages; part 2 re-parses and the page counts add up", async () => {
    const pdf = await manyPagePdf(25, 1024 * 1024);
    expect(pdf.byteLength).toBeGreaterThan(25 * 1024 * 1024);
    const first = await filePart(input({ bytes: pdf, fileName: "big.pdf", mimeType: "application/pdf" }));
    if (!first.ok) throw new Error(first.message);
    expect(first.meta.parts).toBeGreaterThanOrEqual(3);
    expect(first.meta.next).toContain("part: 2");
    let pages = 0;
    for (let k = 1; k <= first.meta.parts; k += 1) {
      const r = await filePart(input({ bytes: pdf, fileName: "big.pdf", mimeType: "application/pdf", part: k }));
      if (!r.ok) throw new Error(r.message);
      const bytes = blobOf(r);
      expect(bytes.byteLength).toBeLessThanOrEqual(PART_MAX_BYTES);
      const doc = await PDFDocument.load(bytes);
      expect(r.meta.partName).toBe(`big-pages-${r.meta.pages}-of-25.pdf`);
      expect(r.item).toMatchObject({ type: "resource", resource: { mimeType: "application/pdf" } });
      if (k === 2) expect(doc.getPageCount()).toBeGreaterThan(0);
      pages += doc.getPageCount();
      noUrl(r);
    }
    expect(pages).toBe(25);
  }, SLOW);

  it("a 25 MB binary comes in byte parts; joining them in order gives the original bytes", async () => {
    const bin = patterned(25 * 1024 * 1024);
    const parts: Uint8Array[] = [];
    for (let k = 1; k <= 3; k += 1) {
      const r = await filePart(input({ bytes: bin, fileName: "video.mp4", mimeType: "video/mp4", part: k }));
      if (!r.ok) throw new Error(r.message);
      expect(r.meta).toMatchObject({ parts: 3, part: k, partName: `video.mp4.part${k}of3`, size: bin.byteLength });
      expect(r.meta.howToJoin).toContain('copy /b "video.mp4.part1of3"+"video.mp4.part2of3"+"video.mp4.part3of3" "video.mp4"');
      expect(r.item).toMatchObject({ type: "resource", resource: { mimeType: "application/octet-stream" } });
      parts.push(blobOf(r));
      noUrl(r);
    }
    const joined = new Uint8Array(bin.byteLength);
    parts.reduce((at, p) => (joined.set(p, at), at + p.byteLength), 0);
    expect(sameBytes(joined, bin)).toBe(true);
    expect(await filePart(input({ bytes: bin, part: 4 }))).toMatchObject({ ok: false, status: 400 });
  }, SLOW);

  it("a PDF over 10 MB that pdf-lib cannot read falls back to byte parts", async () => {
    const broken = new Uint8Array(PART_MAX_BYTES + 10);
    broken.set(new TextEncoder().encode("%PDF-1.7 not really"));
    const r = await filePart(input({ bytes: broken, fileName: "scan.pdf", mimeType: "application/pdf" }));
    expect(r).toMatchObject({ ok: true, meta: { parts: 2, partName: "scan.pdf.part1of2" } });
  });

  it("over 100 MB nothing is sent; a part past the end is refused; part must be a whole number", async () => {
    expect(await filePart(input({ bytes: new Uint8Array(FILE_MAX_BYTES + 1), fileName: "huge.mov" }))).toEqual({ ok: false, status: 413, message: "huge.mov is 100.0 MB, over the 100.0 MB the connector can send. It is not sent." });
    expect(await filePart(input({ part: 2 }))).toMatchObject({ ok: false, status: 400 });
    expect([partArg(undefined), partArg(2), partArg("3"), partArg(0), partArg(1.5), partArg("x")]).toEqual([1, 2, 3, null, null, null]);
  });
});

describe("safe file names (the iPhone Claude app fails on %20 in a name)", () => {
  it("keeps only letters, digits, - _ . and the extension", () => {
    expect(safeFileName("HC-SO-2611-068-Qi Qi Chong.pdf")).toBe("HC-SO-2611-068-Qi-Qi-Chong.pdf");
    expect(safeFileName("a%20b / c\\d  e.PDF")).toBe("a-20b-c-d-e.pdf");
    expect(safeFileName("\u5f20\u4e09 order.xlsx")).toBe("order.xlsx");
    expect(safeFileName("\u5f20\u4e09.pdf")).toBe("file.pdf");
    expect(safeFileName("  ..report..  ")).toBe("report");
  });
  it("a whole-file reply carries the safe name in meta and uri", async () => {
    const r = await filePart({ bytes: fromB64(PNG_B64), fileName: "HC-SO-2611-068-Qi Qi Chong.pdf", mimeType: "application/pdf", uriKind: "sales_order", uriId: "HC-SO-2611-068", part: 1, callFor: (n) => `part ${n}` });
    if (!r.ok) throw new Error(r.message);
    expect(r.meta.fileName).toBe("HC-SO-2611-068-Qi-Qi-Chong.pdf");
    expect(r.item).toMatchObject({ resource: { uri: "houzs-file://sales_order/HC-SO-2611-068/HC-SO-2611-068-Qi-Qi-Chong.pdf" } });
    expect(JSON.stringify(r.item)).not.toMatch(/%[0-9A-F]{2}/);
  });
});
