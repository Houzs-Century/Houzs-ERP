/**
 * The Sales Report's venue filter as an ILIKE pattern: the same outlet typed in another
 * letter case matches (owner 2026-12-14, "PENANG WATERFRONT CONVENTION CENTRE" split in two),
 * and `%` / `_` / `\` in the name are literal.
 */
export function venueMatch(venue: string): string {
  return venue.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
