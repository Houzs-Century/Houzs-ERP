import { absorbSessionPass, readAuthPass, readAuthToken } from "./authToken";
import { companyHeader } from "./activeCompany";
import { correlatedFetch } from "./requestCorrelation";

const UPLOAD_PREFIX = "/api/public/print-preview/";
const UPLOAD_TIMEOUT_MS = 15_000;

/** The largest file the server parks (backend routes/printPreview.ts). */
export const NAMED_PREVIEW_MAX_BYTES = 20 * 1024 * 1024;

/** Kinds the server parks. It decides from the bytes, so a blob with no type
 *  is offered too. */
const PARKABLE_TYPES = new Set(["", "application/octet-stream", "application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"]);

export function isParkable(blob: Blob): boolean {
  return blob.size > 0 && blob.size <= NAMED_PREVIEW_MAX_BYTES && PARKABLE_TYPES.has(blob.type.toLowerCase());
}

/**
 * Park a PDF or image on the server for an hour and get back a URL that ends in
 * its file name, so the tab shows the name and Download / Save keeps it (a blob
 * URL shows and saves as a GUID). Null when not signed in, refused or failed:
 * the caller then falls back to the blob.
 */
export async function parkNamedPreview(blob: Blob, filename: string): Promise<string | null> {
  const token = readAuthToken();
  if (!token) return null;
  const pass = readAuthPass();
  let signal: AbortSignal | undefined;
  try { signal = AbortSignal.timeout(UPLOAD_TIMEOUT_MS); } catch { signal = undefined; }
  try {
    const res = await correlatedFetch(`/api/print-preview?filename=${encodeURIComponent(filename)}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": blob.type || "application/octet-stream",
        ...(pass ? { "x-session-pass": pass } : {}),
        ...companyHeader(),
      },
      body: blob,
      signal,
    });
    absorbSessionPass(res);
    if (!res.ok) return null;
    const body = (await res.json()) as { path?: unknown };
    return typeof body.path === "string" && body.path.startsWith(UPLOAD_PREFIX) ? body.path : null;
  } catch {
    return null;
  }
}
