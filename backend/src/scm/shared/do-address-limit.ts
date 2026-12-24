/** The widest a Delivery Order's address1 / address2 may be (owner decision 2026-12-24).
 *  Two byte-identical copies: backend/src/scm/shared (the server refuses on it) and
 *  frontend/src/vendor/shared (the desktop and phone forms show it while typing). */
export const DO_ADDRESS_LINE_MAX = 100;

const LINES = [['address1', 'Address line 1'], ['address2', 'Address line 2']] as const;

export type DoAddressKey = (typeof LINES)[number][0];
export type DoAddressLines = Readonly<Partial<Record<DoAddressKey, unknown>>>;

/** What is wrong with one line, or null. `stored` is the saved DO (null when
 *  there is none yet): a line saved before the limit and left as it was passes. */
export function doAddressLineError(key: DoAddressKey, next: DoAddressLines, stored: DoAddressLines | null): string | null {
  const value = next[key];
  if (typeof value !== 'string' || value.length <= DO_ADDRESS_LINE_MAX) return null;
  if (stored && stored[key] === value) return null;
  const label = LINES.find(([k]) => k === key)![1];
  return `${label} has ${value.length} characters. The limit is ${DO_ADDRESS_LINE_MAX}. Remove ${value.length - DO_ADDRESS_LINE_MAX} or move them to the other address line.`;
}

/** The 400 body for a DO address over the limit, or null when both lines fit. */
export function doAddressRefusal(next: DoAddressLines, stored: DoAddressLines | null): { error: 'do_address_too_long'; message: string; fields: DoAddressKey[] } | null {
  const bad = LINES.flatMap(([key]) => {
    const message = doAddressLineError(key, next, stored);
    return message ? [{ key, message }] : [];
  });
  return bad.length === 0 ? null : { error: 'do_address_too_long', message: bad[0]!.message, fields: bad.map((b) => b.key) };
}
