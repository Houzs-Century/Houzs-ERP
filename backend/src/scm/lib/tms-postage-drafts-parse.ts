/** One parcel of a create request: its lines are merged, one entry per SO line. */
export type PostageParcel = {
  warehouseId: string;
  addressSoNumber: string | null;
  lines: Array<{ soItemId: string; qty: number }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PARCELS = 100;
const MAX_LINES = 200;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const unknownKey = (o: Obj, known: readonly string[]) => Object.keys(o).find((k) => !known.includes(k));

/** True for a UUID in any letter case. */
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/**
 * The body of contract endpoint 4 (`createPostageDrafts`), or the first thing
 * wrong with it, named by its place in the body. Ids come back in lower case, as
 * Postgres returns them. An SO line named twice in one parcel is added up. The
 * whole request holds at most 200 lines, the longest id list one read can carry.
 */
export function parsePostageDrafts(body: unknown): { ok: true; parcels: PostageParcel[] } | { ok: false; message: string } {
  const bad = (message: string) => ({ ok: false as const, message });
  if (!isObj(body)) return bad('The body must be a JSON object');
  const extra = unknownKey(body, ['parcels']);
  if (extra) return bad(`${extra} is not a known field`);
  if (!Array.isArray(body.parcels) || body.parcels.length === 0) return bad('parcels is missing or empty');
  if (body.parcels.length > MAX_PARCELS) return bad(`parcels has more than ${MAX_PARCELS} entries`);

  const parcels: PostageParcel[] = [];
  for (const [i, p] of (body.parcels as unknown[]).entries()) {
    const at = `parcels[${i}]`;
    if (!isObj(p)) return bad(`${at} is not an object`);
    const extraP = unknownKey(p, ['warehouseId', 'addressSoNumber', 'lines']);
    if (extraP) return bad(`${at}.${extraP} is not a known field`);
    if (!isUuid(p.warehouseId)) return bad(`${at}.warehouseId is not a UUID`);
    if (p.addressSoNumber !== undefined && (typeof p.addressSoNumber !== 'string' || p.addressSoNumber === '')) {
      return bad(`${at}.addressSoNumber is not an SO number`);
    }
    if (!Array.isArray(p.lines) || p.lines.length === 0) return bad(`${at}.lines is missing or empty`);
    const qtyById = new Map<string, number>();
    for (const [j, l] of (p.lines as unknown[]).entries()) {
      const atLine = `${at}.lines[${j}]`;
      if (!isObj(l)) return bad(`${atLine} is not an object`);
      const extraL = unknownKey(l, ['soItemId', 'qty']);
      if (extraL) return bad(`${atLine}.${extraL} is not a known field`);
      if (!isUuid(l.soItemId)) return bad(`${atLine}.soItemId is not a UUID`);
      if (typeof l.qty !== 'number' || !Number.isSafeInteger(l.qty) || l.qty < 1) return bad(`${atLine}.qty is not a whole number of 1 or more`);
      const id = l.soItemId.toLowerCase();
      qtyById.set(id, (qtyById.get(id) ?? 0) + l.qty);
    }
    parcels.push({
      warehouseId: p.warehouseId.toLowerCase(),
      addressSoNumber: (p.addressSoNumber as string | undefined) ?? null,
      lines: [...qtyById].map(([soItemId, qty]) => ({ soItemId, qty })),
    });
  }
  if (parcels.reduce((n, p) => n + p.lines.length, 0) > MAX_LINES) return bad(`The parcels have more than ${MAX_LINES} lines in all. Send them in smaller requests`);
  return { ok: true, parcels };
}
