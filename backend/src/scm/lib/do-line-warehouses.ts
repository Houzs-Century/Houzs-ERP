/* company-scope-file: this module WRITES NOTHING. Its two reads are keyed on
   ids the caller resolved under its own company predicate, and the company is
   a REQUIRED argument on the default-warehouse fallback — which is the whole
   point of that signature; see inventory-movements.ts defaultWarehouseId. */
import { defaultWarehouseId } from './inventory-movements';
import { UUID_CHUNK } from './paginate-all';
import { loadLoanExits, loadLoanTakenByOtherDos, splitDoLineLegs, type DoLineLeg } from './loan-warehouse';
import { DO_SHIPPED_STATES } from '../shared/do-shipped-states';

type LineIn = { id: string; so_item_id?: string | null; qty?: number | null };
type Header = { warehouseId: string | null; companyId: number | undefined };

export type DoLineStock =
  | { ok: true; primary: Map<string, string | null>; legs: Map<string, DoLineLeg[]> }
  | { ok: false; reason: string };

/**
 * Where each DO line's units leave from. `legs` is what a stock write uses: a
 * line whose SO line is partly on loan (Consignment Note) ships the lent units
 * from ON LOAN and the rest from its own warehouse (SO line, else DO header,
 * else company default). `primary` is the one warehouse a line is shown or
 * checked against: ON LOAN only when every unit comes from loan. A failed loan
 * read is returned as ok:false, never as "not on loan".
 */
export async function resolveDoLineStock(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see resolveDoLineWarehouses
  sb: any,
  items: readonly LineIn[],
  headerWarehouseId: string | null,
  companyId: number | undefined,
  deliveryOrderId: string | null,
): Promise<DoLineStock> {
  return resolveCore(sb, items, () => ({ warehouseId: headerWarehouseId, companyId }), deliveryOrderId);
}

/** Units this DO can still take from ON LOAN for one SO line, once that line names `itemCode`. */
export async function loanUnitsLeft(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see resolveDoLineWarehouses
  sb: any, soItemId: string, itemCode: string, deliveryOrderId: string,
): Promise<{ ok: true; units: number } | { ok: false; reason: string }> {
  const loan = await loadLoanExits(sb, [soItemId], DO_SHIPPED_STATES, new Map([[soItemId, itemCode]]));
  if (!loan.ok) return loan;
  const exit = loan.exits.get(soItemId);
  if (!exit) return { ok: true, units: 0 };
  const taken = await loadLoanTakenByOtherDos(sb, [soItemId], [exit.warehouseId], deliveryOrderId);
  if (!taken.ok) return taken;
  return { ok: true, units: Math.max(0, exit.lentQty - (taken.taken.get(soItemId) ?? 0)) };
}

async function resolveCore<T extends LineIn>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see resolveDoLineWarehouses
  sb: any,
  items: readonly T[],
  headerOf: (item: T) => Header,
  deliveryOrderId: string | null,
): Promise<DoLineStock> {
  const soItemIds = [...new Set(items
    .map((it) => it.so_item_id ?? null)
    .filter((x): x is string => !!x))];
  const soWh = new Map<string, string | null>();
  for (let i = 0; i < soItemIds.length; i += UUID_CHUNK) {
    const { data: soRows, error } = await sb.from('mfg_sales_order_items')
      .select('id, warehouse_id').in('id', soItemIds.slice(i, i + UUID_CHUNK));
    if (error) {
      // eslint-disable-next-line no-console
      console.error('[do-warehouse] SO-line warehouse read failed; every line falls back to the DO header:', error.message);
    }
    for (const r of (soRows ?? []) as Array<{ id: string; warehouse_id: string | null }>) {
      soWh.set(r.id, r.warehouse_id ?? null);
    }
  }
  const loan = await loadLoanExits(sb, soItemIds, DO_SHIPPED_STATES, new Map());
  if (!loan.ok) return loan;
  const lentSo = [...loan.exits.keys()];
  const taken = await loadLoanTakenByOtherDos(sb, lentSo, [...new Set([...loan.exits.values()].map((e) => e.warehouseId))], deliveryOrderId);
  if (!taken.ok) return taken;
  const defaults = new Map<number | undefined, Promise<string | null>>();
  const defaultOf = (companyId: number | undefined): Promise<string | null> => {
    const hit = defaults.get(companyId);
    if (hit) return hit;
    const p = defaultWarehouseId(sb, companyId);
    defaults.set(companyId, p);
    return p;
  };
  const own = new Map<string, string | null>();
  for (const it of items) {
    const head = headerOf(it);
    const fallback = head.warehouseId ?? (await defaultOf(head.companyId));
    const fromSo = it.so_item_id ? (soWh.get(it.so_item_id) ?? null) : null;
    own.set(it.id, fromSo ?? fallback);
  }
  const legs = splitDoLineLegs(
    items.map((it) => ({
      id: it.id, soItemId: it.so_item_id ?? null, ownWarehouseId: own.get(it.id) ?? null,
      qty: it.qty == null ? Number.MAX_SAFE_INTEGER : Number(it.qty),
    })),
    loan.exits, taken.taken,
  );
  const primary = new Map<string, string | null>();
  for (const it of items) {
    const l = legs.get(it.id) ?? [];
    const exit = it.so_item_id ? loan.exits.get(it.so_item_id) : undefined;
    const allFromLoan = !!exit && l.length > 0 && l.every((x) => x.fromLoan);
    primary.set(it.id, allFromLoan ? exit.warehouseId : (own.get(it.id) ?? null));
  }
  return { ok: true, primary, legs };
}

export async function resolveDoLineWarehouses(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- unchanged from delivery-orders-mfg.ts: the PostgREST-shaped client has no honest type until schema.pg.ts covers the SCM tables.
  sb: any,
  items: Array<{ id: string; so_item_id?: string | null; qty?: number | null }>,
  headerWarehouseId: string | null,
  companyId: number | undefined,
  deliveryOrderId: string | null,
): Promise<Map<string, string | null>> {
  const r = await resolveCore(sb, items, () => ({ warehouseId: headerWarehouseId, companyId }), deliveryOrderId);
  if (!r.ok) throw new Error(r.reason);
  return r.primary;
}

/** The one warehouse per line over lines of MANY delivery orders (see
 *  resolveDoLineStock `primary`). Throws when the loan read fails: no caller
 *  may treat a lent line as stock of its own warehouse. */
export async function resolveDoLineWarehousesForDos<T extends LineIn>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see resolveDoLineWarehouses
  sb: any,
  items: readonly T[],
  headerOf: (item: T) => Header,
): Promise<Map<string, string | null>> {
  const r = await resolveCore(sb, items, headerOf, null);
  if (!r.ok) throw new Error(r.reason);
  return r.primary;
}

/** The part of each line that leaves its own warehouse (racks live there, not in ON LOAN). */
export function ownWarehouseLegs<T extends { id: string }>(
  legs: ReadonlyMap<string, DoLineLeg[]>,
  items: readonly T[],
): { lineWh: Map<string, string | null>; items: T[] } {
  const lineWh = new Map<string, string | null>();
  const out: T[] = [];
  for (const it of items) {
    const own = (legs.get(it.id) ?? []).find((l) => !l.fromLoan);
    if (!own) continue;
    lineWh.set(it.id, own.warehouseId);
    out.push({ ...it, qty: own.qty });
  }
  return { lineWh, items: out };
}

export function doShipFromWarehouseId(
  headerWarehouseId: string | null,
  lineWarehouses: ReadonlyMap<string, string | null>,
): string | null {
  if (headerWarehouseId) return headerWarehouseId;
  const all = [...lineWarehouses.values()];
  if (all.length === 0 || all.some((w) => !w)) return null;
  const uniq = new Set(all);
  return uniq.size === 1 ? (all[0] as string) : null;
}
