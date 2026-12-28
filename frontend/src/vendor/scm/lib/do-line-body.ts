const asPicked = (line: Record<string, unknown>): string => {
  const variants: Record<string, unknown> = { ...((line.variants ?? {}) as Record<string, unknown>) };
  delete variants.totalHeight;
  return JSON.stringify([line.itemCode, variants]);
};

/** The PATCH body of a saved DO line whose product and spec are locked. They are
    left out while they are as the form was opened; a product or option picked
    before the lock came is sent, so the server refuses it with the reason instead
    of it being dropped. The line card fills in `itemGroup` and `totalHeight` by
    itself, so those two alone are no edit. `opened` is the line's body as JSON
    when the form was opened. */
export function lockedDoLineBody(body: Record<string, unknown>, opened: string): Record<string, unknown> {
  if (asPicked(body) !== asPicked(JSON.parse(opened) as Record<string, unknown>)) return body;
  const rest = { ...body };
  for (const key of ['itemCode', 'itemGroup', 'variants']) delete rest[key];
  return rest;
}
