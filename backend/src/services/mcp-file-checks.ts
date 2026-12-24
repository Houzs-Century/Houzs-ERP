import { DOC_FILE_MIMES } from "../scm/lib/doc-files";

/** The largest file the AI may attach. */
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
/** The only file types the AI may attach: the ERP's own document-file types (one home, scm/lib/doc-files.ts). */
export const ATTACHMENT_MIME: ReadonlySet<string> = DOC_FILE_MIMES;
/** Those of them that are pictures, for a place that takes a photo and nothing else. Derived, so the list of image types has no second home. */
export const ATTACHMENT_IMAGE_MIME: readonly string[] = [...ATTACHMENT_MIME].filter((m) => m.startsWith("image/"));
const EXT: Record<string, string[]> = { "image/jpeg": ["jpg", "jpeg"], "image/png": ["png"], "image/webp": ["webp"], "application/pdf": ["pdf"] };
const EXECUTABLE_EXT = /\.(exe|dll|bat|cmd|com|scr|msi|ps1|sh|js|mjs|vbs|jar|apk|app|html?|svg|php|py|rb|pl|zip|7z|rar|docm|xlsm)$/i;

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

function head(b64: string, n: number): number[] {
  const take = b64.slice(0, Math.ceil((n * 4) / 3) + 4).replace(/=+$/, "");
  const bin = atob(take.slice(0, take.length - (take.length % 4)));
  return [...bin].slice(0, n).map((ch) => ch.charCodeAt(0));
}

/** What the content is, by its first bytes. */
export function sniff(b64: string): string | null {
  let h: number[];
  try {
    h = head(b64, 16);
  } catch {
    return null;
  }
  const at = (i: number, ...bytes: number[]) => bytes.every((b, k) => h[i + k] === b);
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (at(0, 0x25, 0x50, 0x44, 0x46)) return "application/pdf";
  return null;
}

/** Executable or script content, whatever it is called. */
export function looksExecutable(b64: string): boolean {
  let h: number[];
  try {
    h = head(b64, 8);
  } catch {
    return true;
  }
  const s = String.fromCharCode(...h);
  return s.startsWith("MZ") || s.startsWith("\x7fELF") || s.startsWith("#!") || s.startsWith("PK\x03\x04") || s.startsWith("\xca\xfe\xba\xbe") || /^\s*</.test(s);
}

function bytesOf(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const trailing = (b: Uint8Array, end: number) => b.subarray(end).some((x) => x !== 0);

function pngProblem(b: Uint8Array): string | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 8;
  while (i + 12 <= b.length) {
    const len = v.getUint32(i);
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    const next = i + 12 + len;
    if (next > b.length) return "the PNG is cut short";
    if (type === "IEND") return trailing(b, next) ? "data is hidden after the end of the PNG" : null;
    i = next;
  }
  return "the PNG has no end marker";
}

function jpegProblem(b: Uint8Array): string | null {
  let i = 2;
  while (i + 1 < b.length) {
    if (b[i] !== 0xff) return "the JPEG is damaged";
    const m = b[i + 1];
    if (m === 0xff) {
      i += 1;
      continue;
    }
    if (m === 0xd9) return trailing(b, i + 2) ? "data is hidden after the end of the JPEG" : null;
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    if (i + 3 >= b.length) break;
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return "the JPEG is damaged";
    i += 2 + len;
    if (m === 0xda) {
      while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0x00 && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i += 1;
    }
  }
  return "the JPEG has no end marker";
}

function webpProblem(b: Uint8Array): string | null {
  const size = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(4, true);
  const end = 8 + size + (size % 2);
  if (end > b.length) return "the WebP is cut short";
  return trailing(b, end) ? "data is hidden after the end of the WebP" : null;
}

/** PDF names that run something (JavaScript, open actions, launches, embedded files), compared after #xx decoding. */
export const PDF_ACTIVE = /\/(JavaScript|JS|OpenAction|AA|Launch|EmbeddedFile|EmbeddedFiles|RichMedia|SubmitForm|ImportData|GoToE|GoToR|XFA)(?![A-Za-z0-9])/;
function pdfProblem(b: Uint8Array): string | null {
  let text = "";
  for (let i = 0; i < b.length; i += 0x8000) text += String.fromCharCode(...b.subarray(i, i + 0x8000));
  const names = text.replace(/\/[^\s/<>[\]()]*/g, (n) => n.replace(/#([0-9a-fA-F]{2})/g, (_x, h: string) => String.fromCharCode(parseInt(h, 16))));
  const hit = PDF_ACTIVE.exec(names);
  return hit ? `the PDF contains active content (/${hit[1]}); print it to a plain PDF or send a photo` : null;
}

/** The content checks past the first bytes, by type. */
export function contentProblem(mime: string, b64: string): string | null {
  let b: Uint8Array;
  try {
    b = bytesOf(b64);
  } catch {
    return "the file is not valid base64";
  }
  if (mime === "image/png") return pngProblem(b);
  if (mime === "image/jpeg") return jpegProblem(b);
  if (mime === "image/webp") return webpProblem(b);
  if (mime === "application/pdf") return pdfProblem(b);
  return "unknown type";
}

/** A safe file name: no path, plain characters, the type's own extension. */
export function safeFileName(raw: unknown, mime: string): string {
  const base = String(raw ?? "").split(/[\\/]/).pop() ?? "";
  let name = base.replace(/[^\w .()-]/g, "_").replace(/\s+/g, " ").trim().slice(0, 90) || "attachment";
  const exts = EXT[mime] ?? [];
  const ext = (/\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1] ?? "").toLowerCase();
  if (!exts.includes(ext)) name = `${name.replace(/\.[A-Za-z0-9]{1,5}$/, "")}.${exts[0] ?? "bin"}`;
  return name;
}

/** Every check on the file; the error a person reads, or null. Run at propose time and again in the write fence. */
export function attachmentFileError(mime: unknown, b64: unknown, fileName: unknown, imagesOnly = false): string | null {
  const m = String(mime ?? "").toLowerCase().trim();
  if (!ATTACHMENT_MIME.has(m)) return `Only JPEG, PNG, WebP photos or PDF files can be attached (got ${m.slice(0, 40) || "no type"}).`;
  if (imagesOnly && !m.startsWith("image/")) return "This place takes photos only (JPEG, PNG or WebP).";
  if (EXECUTABLE_EXT.test(String(fileName ?? ""))) return "That file name is a program or script type; it cannot be attached.";
  const data = String(b64 ?? "").replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (!data || !B64.test(data)) return "The file must be sent as base64.";
  const bytes = Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  if (bytes > MAX_ATTACHMENT_BYTES) return `The file is ${Math.ceil(bytes / 1048576)} MB; at most 5 MB can be attached.`;
  if (bytes < 16) return "The file is empty.";
  if (looksExecutable(data)) return "That file is a program, archive or web page, not a photo or PDF; it cannot be attached.";
  const real = sniff(data);
  if (!real) return "The file is not a readable photo or PDF.";
  if (real !== m) return `The file is a ${real}, not the ${m} it says it is.`;
  const bad = contentProblem(m, data);
  if (bad) return `That file cannot be attached: ${bad}.`;
  return null;
}

/**
 * One pending card's file, ready to serve back to the person it belongs to: the bytes, and the type the CONTENT
 * is, sniffed again. The stored type is never echoed back, or a card could serve a page from the ERP's own origin
 * (owner 2026-12-24).
 */
export function servableFile(b64: string, fileName: unknown): { bytes: Uint8Array; mime: string; name: string } | { problem: string; status: 415 | 422 } {
  const real = sniff(b64);
  if (!real || !ATTACHMENT_MIME.has(real)) return { problem: "That file is not a kind the ERP shows.", status: 415 };
  try {
    return { bytes: bytesOf(b64), mime: real, name: safeFileName(fileName, real) };
  } catch {
    return { problem: "That file could not be read back.", status: 422 };
  }
}
