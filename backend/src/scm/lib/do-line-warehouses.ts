/* company-scope-file: this module WRITES NOTHING. Its two reads are keyed on
   ids the caller resolved under its own company predicate, and the company is
   a REQUIRED argument on the default-warehouse fallback — which is the whole
   point of that signature; see inventory-movements.ts defaultWarehouseId. */
import { defaultWarehouseId } from './inventory-movements';
import { UUID_CHUNK } from './paginate-all';
import { loadLoanExits } from './loan-warehouse';
import { DO_SHIPPED_STATES } from '../shared/do-shipped-states';

export async function resolveDoLineWarehouses(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- unchanged from delivery-orders-mfg.ts: the PostgREST-shaped client has no honest type until schema.pg.ts covers the SCM tables.
  sb: any,
  items: Array<{ id: string; so_item_id?: string | null }>,
  headerWarehouseId: string | null,
  companyId: number | undefined,
): Promise<Map<string, string | null>> {
  return resolveDoLineWarehousesForDos(sb, items, () => ({ warehouseId: headerWarehouseId, companyId }));
}

/** The same rule over lines of MANY delivery orders: each line's SO-line
 *  warehouse, else its own DO's header warehouse, else that DO company's
 *  default. One chunked SO-line read, one default read per company. */
export async function resolveDoLineWarehousesForDos<T extends { id: string; so_item_id?: string | null }>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see resolveDoLineWarehouses
  sb: any,
  items: readonly T[],
  headerOf: (item: T) => { warehouseId: string | null; companyId: number | undefined },
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const soItemIds = [...new Set(items
    .map((it) => it.so_item_id ?? null)
    .filter((x): x is string => !!x))];
  const soWh = new Map<string, string | null>();
  const soItem = new Map<string, { item_code: string }>();
  for (let i = 0; i < soItemIds.length; i += UUID_CHUNK) {
    const { data: soRows, error } = await sb.from('mfg_sales_order_items')
      .select('id, warehouse_id, item_code').in('id', soItemIds.slice(i, i + UUID_CHUNK));
    if (error) {
      // eslint-disable-next-line no-console
      console.error('[do-warehouse] SO-line warehouse read failed; every line falls back to the DO header:', error.message);
    }
    for (const r of (soRows ?? []) as Array<{ id: string; warehouse_id: string | null; item_code: string | null }>) {
      soWh.set(r.id, r.warehouse_id ?? null);
      if (r.item_code) soItem.set(r.id, { item_code: r.item_code });
    }
  }
  const loanExit = await loadLoanExits(sb, soItem, DO_SHIPPED_STATES);
  const defaults = new Map<number | undefined, Promise<string | null>>();
  const defaultOf = (companyId: number | undefined): Promise<string | null> => {
    const hit = defaults.get(companyId);
    if (hit) return hit;
    const p = defaultWarehouseId(sb, companyId);
    defaults.set(companyId, p);
    return p;
  };
  for (const it of items) {
    const head = headerOf(it);
    const fallback = head.warehouseId ?? (await defaultOf(head.companyId));
    const fromLoan = it.so_item_id ? (loanExit.get(it.so_item_id) ?? null) : null;
    const fromSo = it.so_item_id ? (soWh.get(it.so_item_id) ?? null) : null;
    out.set(it.id, fromLoan ?? fromSo ?? fallback);
  }
  return out;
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
