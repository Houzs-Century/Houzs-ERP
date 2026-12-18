import { scopeToCompanyId, scopeToCompanyIdOrOpen } from './companyScope';
import { chunkIn } from './paginate-all';
import { bindingKindOf, type BindingKind } from './hard-bound-batch-binding';
import { isBoundLineForCompany } from './so-stock-allocation';

export type BindingKindRow = {
  id: string;
  company_id?: number | null;
  item_group?: string | null;
  item_code?: string | null;
  stock_status?: string | null;
  allocated_batch_no?: string | null;
  c2_order_bound: boolean | null;
};

/** binding_kind / binding_ref per Sales Order line ('po' = hard binding on its
 *  own PO, 'stock' = soft binding on pooled stock), for every screen that shows
 *  a line's stock status. `companyId` is the active company and is the read's
 *  only boundary; a row's own company_id wins when present. Throws on a failed
 *  read, like every caller's other line reads. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
export async function soLineBindingKinds(sb: any, companyId: number | null, rows: readonly BindingKindRow[]): Promise<Map<string, BindingKind>> {
  const companyOf = (r: BindingKindRow): number | null => (r.company_id ?? companyId ?? null);
  const needOwn = rows.filter((r) => needsOwnPo(r, companyId));
  const ownBySo = new Map<string, string[]>();
  for (const co of new Set(needOwn.map(companyOf))) {
    if (co == null) continue;
    const { data, error } = await chunkIn<{ so_item_id: string; po: { po_number: string } | Array<{ po_number: string }> | null }>(
      needOwn.filter((r) => companyOf(r) === co).map((r) => r.id), (batch, from, to) => scopeToCompanyId(sb
        .from('purchase_order_items').select('so_item_id, po:purchase_orders!inner(po_number)'), co)
        .in('so_item_id', batch)
        .gt('received_qty', 0)
        .order('id').range(from, to));
    if (error) throw new Error(`binding kind PO read failed: ${error.message}`);
    for (const r of data) {
      const po = Array.isArray(r.po) ? r.po[0]?.po_number : r.po?.po_number;
      if (!po) continue;
      const list = ownBySo.get(String(r.so_item_id)) ?? [];
      if (!list.includes(po)) list.push(po);
      ownBySo.set(String(r.so_item_id), list);
    }
  }
  return bindingKindsFrom(rows, companyId, ownBySo);
}

const companyOfRow = (r: BindingKindRow, companyId: number | null): number | null => (r.company_id ?? companyId ?? null);
const boundRow = (r: BindingKindRow, companyId: number | null): boolean =>
  isBoundLineForCompany(companyOfRow(r, companyId), r.item_group ?? null, r.item_code ?? null, r.c2_order_bound);

/** PURE. Whether a line's binding depends on its own received PO lines (READY/PARTIAL and bound for its company). */
export function needsOwnPo(r: BindingKindRow, companyId: number | null): boolean {
  return (r.stock_status === 'READY' || r.stock_status === 'PARTIAL') && boundRow(r, companyId);
}

/** PURE. soLineBindingKinds' answer from the lines and each line's own received PO numbers. */
export function bindingKindsFrom(
  rows: readonly BindingKindRow[],
  companyId: number | null,
  ownBySo: ReadonlyMap<string, string[]>,
): Map<string, BindingKind> {
  const out = new Map<string, BindingKind>();
  const companyOf = (r: BindingKindRow) => companyOfRow(r, companyId);
  const bound = (r: BindingKindRow) => boundRow(r, companyId);
  for (const r of rows) {
    out.set(r.id, bindingKindOf({
      companyId: companyOf(r),
      hardBound: bound(r),
      stockStatus: r.stock_status ?? null,
      allocatedBatchNo: r.allocated_batch_no ?? null,
    }, ownBySo.get(r.id) ?? []));
  }
  return out;
}

/** The same answer for screens that hold only line ids (the DO picker): reads
 *  the lines inside `companyId`, then derives as above. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
export async function soLineBindingKindsByIds(sb: any, companyId: number | null, ids: readonly string[]): Promise<Map<string, BindingKind>> {
  const { data, error } = await chunkIn<BindingKindRow>([...new Set(ids)], (batch, from, to) => scopeToCompanyIdOrOpen(sb
    .from('mfg_sales_order_items').select('id, company_id, item_group, item_code, stock_status, allocated_batch_no, c2_order_bound'), companyId)
    .in('id', batch).order('id').range(from, to));
  if (error) throw new Error(`binding kind line read failed: ${error.message}`);
  return soLineBindingKinds(sb, companyId, data);
}
