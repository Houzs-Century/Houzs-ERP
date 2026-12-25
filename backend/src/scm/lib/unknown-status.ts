import type { Context, Next } from 'hono';

const ENUM_REFUSED = /invalid input value for enum [\w."]+: "([^"]*)"/;

/** A list asked for a status it does not have: said in a sentence, not as a failed read. */
export function unknownStatusInWords() {
  return async (c: Context, next: Next): Promise<void> => {
    await next();
    if (c.req.method !== 'GET' || c.res.status !== 500 || !c.req.query('status')) return;
    const text = await c.res.clone().text();
    const asked = ENUM_REFUSED.exec(text.replaceAll('\\"', '"'))?.[1];
    if (asked === undefined) return;
    const message = `"${asked}" is not a status on this list. Ask for the list without a status to see the ones in use.`;
    c.res = undefined;
    c.res = c.json({ error: 'unknown_status', message }, 400);
  };
}
