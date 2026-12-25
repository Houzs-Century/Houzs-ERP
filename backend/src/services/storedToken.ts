export const STORED_TOKEN_PREFIX = "h1:";

/**
 * The form a bearer secret (session token, password-reset token) is stored in
 * the DB: `h1:` + SHA-256 hex, never the secret itself (security audit ERP-24,
 * 2026-12-15). Rows written before this change hold the raw token; lookups
 * bind both forms (`storedTokenPair`) until those rows are rehashed or expire.
 */
export async function storedTokenKey(token: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const bytes = new Uint8Array(buf);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return STORED_TOKEN_PREFIX + hex;
}

/** True when a stored `token` column value is already the hashed form. */
export function isStoredTokenKey(stored: string): boolean {
  return stored.startsWith(STORED_TOKEN_PREFIX);
}

/** The two binds for `token IN (?, ?)`: the hashed key first, then the raw
 *  token that a row written before ERP-24 still holds. A presented value that
 *  is itself in the stored form (a leaked hash) never matches as raw: minted
 *  tokens are base64url and never contain the prefix's colon. */
export async function storedTokenPair(token: string): Promise<[string, string]> {
  const key = await storedTokenKey(token);
  return [key, isStoredTokenKey(token) ? key : token];
}
