const SPEC_KEYS = ['itemCode', 'itemGroup', 'variants'] as const;

/** The PATCH body of a saved DO line whose product and spec are locked. A value
    that is still as the form was opened is left out; one edited before the lock
    came is sent, so the server refuses it with the reason instead of it being
    dropped. `opened` is the line's body as JSON when the form was opened. */
export function lockedDoLineBody(body: Record<string, unknown>, opened: string): Record<string, unknown> {
  const was = JSON.parse(opened) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(body).filter(([key, value]) =>
    !(SPEC_KEYS as readonly string[]).includes(key) || JSON.stringify(value) !== JSON.stringify(was[key])));
}
