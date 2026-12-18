import { Hono } from "hono";
import type { Env } from "../types";

export const PRINT_PREVIEW_PREFIX = "print-preview/";
export const PRINT_PREVIEW_TTL_MS = 60 * 60 * 1000;
export const PRINT_PREVIEW_MAX_BYTES = 20 * 1024 * 1024;
const ID_RE = /^[0-9a-f]{32}$/;

/** The only kinds a parked preview may hold: what a browser tab shows by
 *  itself and that cannot run script. HTML and SVG are refused on purpose. */
export type PreviewKind = { mime: string; ext: string };

const KINDS: { kind: PreviewKind; signature: [number, number[]][] }[] = [
  { kind: { mime: "application/pdf", ext: "pdf" }, signature: [[0, [0x25, 0x50, 0x44, 0x46, 0x2d]]] },
  { kind: { mime: "image/png", ext: "png" }, signature: [[0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]]] },
  { kind: { mime: "image/jpeg", ext: "jpg" }, signature: [[0, [0xff, 0xd8, 0xff]]] },
  { kind: { mime: "image/gif", ext: "gif" }, signature: [[0, [0x47, 0x49, 0x46, 0x38]]] },
  { kind: { mime: "image/webp", ext: "webp" }, signature: [[0, [0x52, 0x49, 0x46, 0x46]], [8, [0x57, 0x45, 0x42, 0x50]]] },
];

/** The kind the bytes really are, read from their first bytes, never from a
 *  declared type. */
export function previewKindOf(bytes: Uint8Array): PreviewKind | null {
  const match = KINDS.find((k) => k.signature.every(([at, magic]) => magic.every((b, i) => bytes[at + i] === b)));
  return match?.kind ?? null;
}

function kindOfMime(mime: string | undefined): PreviewKind {
  return KINDS.find((k) => k.kind.mime === mime)?.kind ?? KINDS[0].kind;
}

const EXT_ALIASES: Record<string, string[]> = { jpg: ["jpg", "jpeg"] };

/** A name safe to store and to put in a header: no path, no control or quote
 *  characters, at most 120 characters, always ending in the kind's extension. */
export function sanitizePreviewFilename(raw: string | null | undefined, ext: string): string {
  const base = String(raw ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const own = EXT_ALIASES[ext] ?? [ext];
  const has = own.find((e) => cleaned.toLowerCase().endsWith(`.${e}`));
  const suffix = has ?? ext;
  const stem = (has ? cleaned.slice(0, -(has.length + 1)) : cleaned)
    .replace(/^\.+/, "").slice(0, 119 - suffix.length).trim();
  return `${stem || "document"}.${stem ? suffix : ext}`;
}

/** {@link sanitizePreviewFilename} for a PDF. */
export function sanitizePdfFilename(raw: string | null | undefined): string {
  return sanitizePreviewFilename(raw, "pdf");
}

function newId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** RFC 6266: an ASCII fallback plus the exact UTF-8 name. */
export function inlineDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** POST /api/print-preview?filename=<name>, signed in, body = a PDF or an image
 *  (PNG, JPEG, GIF, WebP) the user already has open: a rendered document or a
 *  stored attachment. Parks it in R2 for an hour under a 128-bit random id
 *  so the viewer can show it from a real URL: Chrome's PDF viewer Download and
 *  Ctrl+S re-fetch the iframe URL outside the service worker, so a cache path
 *  saved index.html as <name>.htm and a blob URL saves under a GUID. Reads no
 *  company data, so there is no company predicate to apply. */
export const printPreviewUpload = new Hono<{ Bindings: Env }>();

printPreviewUpload.post("/", async (c) => {
  const declared = Number(c.req.header("content-length"));
  if (Number.isFinite(declared) && declared > PRINT_PREVIEW_MAX_BYTES) {
    return c.json({ error: "File is larger than 20 MB." }, 413);
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.byteLength > PRINT_PREVIEW_MAX_BYTES) return c.json({ error: "File is larger than 20 MB." }, 413);
  const kind = previewKindOf(bytes);
  if (!kind) return c.json({ error: "Not a PDF or an image." }, 400);

  const filename = sanitizePreviewFilename(c.req.query("filename"), kind.ext);
  const id = newId();
  await c.env.POD_BUCKET.put(`${PRINT_PREVIEW_PREFIX}${id}`, bytes, {
    httpMetadata: { contentType: kind.mime },
    customMetadata: { filename },
  });
  return c.json({ path: `/api/public/print-preview/${id}/${encodeURIComponent(filename)}` }, 201);
});

/** GET /api/public/print-preview/:id/:name, no login: an iframe navigation
 *  cannot carry a Bearer, so the random id is the credential (like the DO-scan
 *  token). 404 past one hour; the daily cron deletes the object. */
export const publicPrintPreview = new Hono<{ Bindings: Env }>();

publicPrintPreview.get("/:id/:name", async (c) => {
  const id = c.req.param("id");
  if (!ID_RE.test(id)) return c.text("Not found", 404);
  const obj = await c.env.POD_BUCKET.get(`${PRINT_PREVIEW_PREFIX}${id}`);
  if (!obj) return c.text("Not found", 404);
  if (Date.now() - obj.uploaded.getTime() > PRINT_PREVIEW_TTL_MS) {
    return c.text("Not found", 404);
  }
  const mime = kindOfMime(obj.httpMetadata?.contentType);
  const filename = sanitizePreviewFilename(obj.customMetadata?.filename ?? c.req.param("name"), mime.ext);
  return new Response(obj.body, {
    headers: {
      "Content-Type": mime.mime,
      "Content-Disposition": inlineDisposition(filename),
      "Content-Length": String(obj.size),
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

/** Delete parked previews past their hour. Run by the daily cron. */
export async function sweepExpiredPrintPreviews(
  bucket: R2Bucket,
  now: number,
): Promise<{ scanned: number; deleted: number }> {
  let cursor: string | undefined;
  let scanned = 0;
  let deleted = 0;
  for (let page = 0; page < 50; page++) {
    const listing = await bucket.list({ prefix: PRINT_PREVIEW_PREFIX, cursor, limit: 1000 });
    const stale = listing.objects.filter((o) => now - o.uploaded.getTime() > PRINT_PREVIEW_TTL_MS).map((o) => o.key);
    scanned += listing.objects.length;
    if (stale.length) {
      await bucket.delete(stale);
      deleted += stale.length;
    }
    if (!listing.truncated) break;
    cursor = listing.cursor;
  }
  return { scanned, deleted };
}
