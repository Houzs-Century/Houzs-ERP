/**
 * Response headers for a user-uploaded file served from R2 (security audit
 * ERP-05/06, 2026-12-15). Only types a browser cannot run script from are
 * served under their own type and may open inline; anything else is served as
 * `application/octet-stream` and always downloaded. Every answer also carries
 * `nosniff` and a CSP sandbox, so even a mislabelled object cannot run in the
 * ERP origin.
 */
export const SAFE_INLINE_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "application/pdf",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-m4v",
]);

export const UPLOAD_CSP = "sandbox; default-src 'none'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'unsafe-inline'";

export function safeFileType(contentType: string | null | undefined): string | null {
  const t = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  return SAFE_INLINE_TYPES.has(t) ? t : null;
}

export function safeFileHeaders(
  contentType: string | null | undefined,
  disposition: "inline" | "attachment",
  dispositionHeader: (kind: "inline" | "attachment") => string | null,
): Record<string, string> {
  const safe = safeFileType(contentType);
  const kind = safe ? disposition : "attachment";
  const headers: Record<string, string> = {
    "Content-Type": safe ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": UPLOAD_CSP,
  };
  const value = dispositionHeader(kind);
  headers["Content-Disposition"] = value ?? kind;
  return headers;
}
