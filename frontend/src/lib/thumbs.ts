
/** Deterministic sibling suffix for thumbnail objects in R2. The backend
 *  mirrors this constant; a thumbnail for key `a/b/c.jpg` always lives at
 *  `a/b/c.jpg.thumb`. Appending to an already-encoded URL segment is safe
 *  because every character in the suffix is URL-unreserved. */
export { THUMB_KEY_SUFFIX } from "../../../shared/src/lib/thumb-key";
import { THUMB_KEY_SUFFIX } from "../../../shared/src/lib/thumb-key";

/** Thumb URL for a main-image URL served by a key-suffix proxy route
 *  (product-model gallery, ASSR attachments, announcement attachments).
 *  NOT valid for signed S3 URLs — those must be signed server-side. */
export function thumbUrlFor(url: string): string {
  return url + THUMB_KEY_SUFFIX;
}

/**
 * Thumb-first loader for the blob-URL display components (ASSR grid,
 * announcement media). Tries `<basePath>.thumb` and falls back to the
 * original on ANY thumb failure — every photo uploaded before thumbnails
 * shipped has no `.thumb` object and 404s. A failure of the ORIGINAL is a
 * real error and propagates to the caller; it is never swallowed here.
 */
export async function loadThumbFirst(
  fetchUrl: (path: string) => Promise<string>,
  basePath: string,
  preferThumb = true,
): Promise<string> {
  if (preferThumb) {
    try {
      return await fetchUrl(thumbUrlFor(basePath));
    } catch {
    }
  }
  return fetchUrl(basePath);
}
