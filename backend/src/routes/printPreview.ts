// ----------------------------------------------------------------------------
// printPreview — a rendered PDF parked on the server for one hour, so the
// in-app viewer can show it from a REAL URL.
//
//   POST /api/print-preview?filename=<name>.pdf   (signed in; body = PDF bytes)
//   GET  /api/public/print-preview/:id/:name      (no login; the id is the key)
//
// Why: the PDF viewer's own Download icon and Ctrl+S re-fetch the iframe's URL
// through the browser's download manager, which skips the service worker. The
// old `/print-preview/<name>.pdf` cache path therefore saved the SPA's
// index.html as `<name>.htm`, and a blob: URL saves under a GUID. A real URL
// that answers application/pdf and ends in the document's name saves as that
// name. The GET cannot carry a Bearer header (an iframe navigation), so the
// 128-bit random id is the credential, exactly like the DO-scan token.
//
// The bytes are what the signed-in user already rendered in the browser; this
// route reads no company data, so there is no company predicate to apply.
// Objects older than an hour answer 404 and the daily cron deletes them.
// ----------------------------------------------------------------------------
import { Hono } from "hono";
import type { Env } from "../types";

export const PRINT_PREVIEW_PREFIX = "print-preview/";
export const PRINT_PREVIEW_TTL_MS = 60 * 60 * 1000;
export const PRINT_PREVIEW_MAX_BYTES = 20 * 1024 * 1024;
const ID_RE = /^[0-9a-f]{32}$/;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

/** A name safe to store and to put in a header: no path, no control or quote
 *  characters, at most 120 characters, always ending in `.pdf`. */
export function sanitizePdfFilename(raw: string | null | undefined): string {
  const base = String(raw ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const stem = cleaned.replace(/\.pdf$/i, "").replace(/^\.+/, "").slice(0, 116).trim();
  return `${stem || "document"}.pdf`;
}

function newId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function isPdf(bytes: Uint8Array): boolean {
  return PDF_MAGIC.every((b, i) => bytes[i] === b);
}

/** RFC 6266: an ASCII fallback plus the exact UTF-8 name. */
export function inlineDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export const printPreviewUpload = new Hono<{ Bindings: Env }>();

printPreviewUpload.post("/", async (c) => {
  const declared = Number(c.req.header("content-length"));
  if (Number.isFinite(declared) && declared > PRINT_PREVIEW_MAX_BYTES) {
    return c.json({ error: "PDF is larger than 20 MB." }, 413);
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.byteLength > PRINT_PREVIEW_MAX_BYTES) return c.json({ error: "PDF is larger than 20 MB." }, 413);
  if (!isPdf(bytes)) return c.json({ error: "Not a PDF." }, 400);

  const filename = sanitizePdfFilename(c.req.query("filename"));
  const id = newId();
  await c.env.POD_BUCKET.put(`${PRINT_PREVIEW_PREFIX}${id}`, bytes, {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: { filename },
  });
  return c.json({ path: `/api/public/print-preview/${id}/${encodeURIComponent(filename)}` }, 201);
});

export const publicPrintPreview = new Hono<{ Bindings: Env }>();

publicPrintPreview.get("/:id/:name", async (c) => {
  const id = c.req.param("id");
  if (!ID_RE.test(id)) return c.text("Not found", 404);
  const obj = await c.env.POD_BUCKET.get(`${PRINT_PREVIEW_PREFIX}${id}`);
  if (!obj) return c.text("Not found", 404);
  if (Date.now() - obj.uploaded.getTime() > PRINT_PREVIEW_TTL_MS) {
    await obj.body.cancel().catch(() => undefined);
    return c.text("Not found", 404);
  }
  const filename = sanitizePdfFilename(obj.customMetadata?.filename ?? c.req.param("name"));
  return new Response(obj.body, {
    headers: {
      "Content-Type": "application/pdf",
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
