import { PDFDocument } from "pdf-lib";

/** The most file bytes (before base64) one connector reply carries (owner 2026-12-13: the file itself, never a link). */
export const PART_MAX_BYTES = 10 * 1024 * 1024;

/** A file over this is not sent at all: the reply names it and its size. */
export const FILE_MAX_BYTES = 100 * 1024 * 1024;

export type ImageItem = { type: "image"; data: string; mimeType: string };
export type ResourceItem = { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };
export type FileItem = ImageItem | ResourceItem;

export type FileMeta = {
  fileName: string;
  mimeType: string;
  size: number;
  parts: number;
  part: number;
  partName: string;
  partSize: number;
  pages?: string;
  next?: string;
  howToJoin?: string;
};

export type FilePart = { ok: true; meta: FileMeta; item: FileItem; note: string } | { ok: false; status: number; message: string };

export type FileInput = {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  uriKind: string;
  uriId: string;
  part: number;
  callFor: (part: number) => string;
};

const EMBEDDABLE_IMAGE = /^image\/(jpeg|png|webp|gif)$/;
const mb = (n: number): string => (n / 1024 / 1024).toFixed(1);

/** Bytes as base64, in chunks so a 10 MB part does not overflow the call stack. */
export function base64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** A stable, non-secret name for a file in a reply; it is not a URL anyone can open. */
export const fileUri = (kind: string, id: string, name: string): string => `houzs-file://${[safeSegment(kind), safeSegment(id), safeFileName(name)].join("/")}`;

/** A path segment with only letters, digits, "-", "_" and ".": any other run becomes one "-", never percent-encoded (the iPhone Claude app cannot download a file whose name carries "%20"). */
export function safeSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 120) || "file";
}

/** A file name made safe the same way, keeping its extension. */
export function safeFileName(raw: string): string {
  const name = raw.trim();
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? "";
  return `${safeSegment(name.slice(0, name.length - ext.length))}${ext.toLowerCase()}`;
}

/** The tool's `part` argument: absent means 1; anything but a whole number of 1 or more is null. */
export function partArg(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return 1;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

/** Page groups whose single-page copies add up to at most `max` bytes; a page over `max` stands alone. */
export async function pdfPageGroups(src: PDFDocument, max: number): Promise<number[][]> {
  const groups: number[][] = [];
  let cur: number[] = [];
  let sum = 0;
  for (let i = 0; i < src.getPageCount(); i += 1) {
    // eslint-disable-next-line no-await-in-loop -- one page at a time keeps one copy in memory, not all of them
    const size = (await pdfOfPages(src, [i])).byteLength;
    if (cur.length && sum + size > max) {
      groups.push(cur);
      cur = [];
      sum = 0;
    }
    cur.push(i);
    sum += size;
  }
  if (cur.length) groups.push(cur);
  return groups;
}

async function pdfOfPages(src: PDFDocument, pages: number[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const p of await doc.copyPages(src, pages)) doc.addPage(p);
  return doc.save();
}

type PdfSplit = { groups: number[][]; pageCount: number; bytes: Uint8Array | null };

async function splitPdf(bytes: Uint8Array, part: number): Promise<PdfSplit | null> {
  try {
    const src = await PDFDocument.load(bytes);
    const groups = await pdfPageGroups(src, PART_MAX_BYTES);
    return { groups, pageCount: src.getPageCount(), bytes: part <= groups.length ? await pdfOfPages(src, groups[part - 1]) : null };
  } catch (e) {
    console.warn("[mcp] pdf not splittable by pages, sending byte parts:", e instanceof Error ? e.message : String(e));
    return null;
  }
}

const stem = (name: string): string => name.replace(/\.pdf$/i, "");

function itemFor(bytes: Uint8Array, mimeType: string, uri: string): FileItem {
  return EMBEDDABLE_IMAGE.test(mimeType) ? { type: "image", data: base64(bytes), mimeType } : { type: "resource", resource: { uri, mimeType, blob: base64(bytes) } };
}

const outOfRange = (part: number, parts: number, name: string): FilePart => ({ ok: false, status: 400, message: `${name} has ${parts} part${parts === 1 ? "" : "s"}; part ${part} does not exist. Ask for part 1 to ${parts}.` });

/**
 * One reply's worth of a file: the whole file when it fits in PART_MAX_BYTES, else part `part` of N. A PDF is cut by
 * pages into whole PDFs; anything else into byte ranges to be joined in order. Over FILE_MAX_BYTES nothing is sent.
 */
export async function filePart(f: FileInput): Promise<FilePart> {
  const name = safeFileName(f.fileName);
  const size = f.bytes.byteLength;
  const mimeType = f.mimeType.toLowerCase();
  if (size > FILE_MAX_BYTES) return { ok: false, status: 413, message: `${name} is ${mb(size)} MB, over the ${mb(FILE_MAX_BYTES)} MB the connector can send. It is not sent.` };
  const base = { fileName: name, mimeType, size };
  if (size <= PART_MAX_BYTES) {
    if (f.part !== 1) return outOfRange(f.part, 1, name);
    return { ok: true, meta: { ...base, parts: 1, part: 1, partName: name, partSize: size }, item: itemFor(f.bytes, mimeType, fileUri(f.uriKind, f.uriId, name)), note: `${mimeType} ${size}B` };
  }
  const pdf = mimeType === "application/pdf" ? await splitPdf(f.bytes, f.part) : null;
  if (pdf && pdf.groups.length) {
    const { groups } = pdf;
    if (!pdf.bytes) return outOfRange(f.part, groups.length, name);
    const { bytes } = pdf;
    const pages = groups[f.part - 1];
    const range = `${pages[0] + 1}-${pages[pages.length - 1] + 1}`;
    const partName = `${stem(name)}-pages-${range}-of-${pdf.pageCount}.pdf`;
    const next = f.part < groups.length ? `Part ${f.part} of ${groups.length}. Next: ${f.callFor(f.part + 1)}.` : `Last part (${groups.length} of ${groups.length}).`;
    return {
      ok: true,
      meta: { ...base, parts: groups.length, part: f.part, partName, partSize: bytes.byteLength, pages: range, next },
      item: { type: "resource", resource: { uri: fileUri(f.uriKind, f.uriId, partName), mimeType: "application/pdf", blob: base64(bytes) } },
      note: `pdf part ${f.part}/${groups.length} pages ${range} ${bytes.byteLength}B of ${size}B`,
    };
  }
  const parts = Math.ceil(size / PART_MAX_BYTES);
  if (f.part > parts) return outOfRange(f.part, parts, name);
  const bytes = f.bytes.subarray((f.part - 1) * PART_MAX_BYTES, Math.min(size, f.part * PART_MAX_BYTES));
  const partName = `${name}.part${f.part}of${parts}`;
  const all = Array.from({ length: parts }, (_, i) => `"${name}.part${i + 1}of${parts}"`).join("+");
  return {
    ok: true,
    meta: {
      ...base,
      parts,
      part: f.part,
      partName,
      partSize: bytes.byteLength,
      next: f.part < parts ? `Part ${f.part} of ${parts}. Next: ${f.callFor(f.part + 1)}.` : `Last part (${parts} of ${parts}).`,
      howToJoin: `Join the parts in order (Windows: copy /b ${all} "${name}").`,
    },
    item: { type: "resource", resource: { uri: fileUri(f.uriKind, f.uriId, partName), mimeType: "application/octet-stream", blob: base64(bytes) } },
    note: `byte part ${f.part}/${parts} ${bytes.byteLength}B of ${size}B`,
  };
}
