/* eslint-disable @typescript-eslint/no-explicit-any -- the scm service client and its untyped rows, as in delivery-return-stock.ts */
import { computeVariantKey, isServiceLine, type VariantAttrs } from '../shared';
import { resolveDrLineWarehouses } from './delivery-return-stock';
import { scopeToCompanyId } from './companyScope';
import { syncDocRacks, racksNotInWarehouse, RACK_REASONS } from './doc-rack-sync';

type DrRackItem = {
  id: string; do_item_id: string | null; item_code: string; item_group: string | null; variants: VariantAttrs | null;
  description: string | null; qty_returned: number | null; rack_id: string | null;
};

/** Returned goods go back on the rack each return line names (owner 2026-12-02)
 *  and come off again when the return is edited or cancelled. Call after every
 *  change to a return. Never throws: the failures come back for the response's
 *  `rackErrors` (see syncDocRacks). */
export async function syncReturnRacks(sb: any, companyId: number, deliveryReturnId: string, performedBy: string): Promise<string[]> {
  try {
    const { data: head, error: hErr } = await scopeToCompanyId(sb.from('delivery_returns')
      .select('return_number, status, warehouse_id').eq('id', deliveryReturnId), companyId).maybeSingle();
    if (hErr) throw new Error(hErr.message);
    const h = head as { return_number: string | null; status: string | null; warehouse_id: string | null } | null;
    if (!h?.return_number) return [];
    const { data: rows, error: iErr } = await scopeToCompanyId(sb.from('delivery_return_items')
      .select('id, do_item_id, item_code, item_group, variants, description, qty_returned, rack_id')
      .eq('delivery_return_id', deliveryReturnId), companyId);
    if (iErr) throw new Error(iErr.message);
    const items = String(h.status ?? '').toUpperCase() === 'CANCELLED'
      ? []
      : ((rows ?? []) as DrRackItem[]).filter((it) => it.rack_id && Number(it.qty_returned ?? 0) > 0
        && !isServiceLine({ itemGroup: it.item_group, itemCode: it.item_code }));
    const lineWh = items.length > 0 ? await resolveDrLineWarehouses(sb, items, h.warehouse_id, companyId) : new Map<string, string | null>();
    const res = await syncDocRacks(sb, {
      companyId, docNo: h.return_number, performedBy,
      placedReason: RACK_REASONS.deliveryReturn.placed, removedReason: RACK_REASONS.deliveryReturn.removed,
      wanted: items.map((it) => ({
        rack_id: it.rack_id as string,
        item_code: it.item_code,
        variant_key: computeVariantKey(it.item_group, it.variants),
        product_name: it.description,
        qty: Number(it.qty_returned ?? 0),
        warehouse_id: lineWh.get(it.id) ?? h.warehouse_id,
      })),
    });
    if (!res.error) return [];
    /* eslint-disable-next-line no-console -- the response carries it too; the log keeps a trace */
    console.error(`[dr-rack] ${h.return_number}: racks not synced:`, res.error);
    return [`Racks of ${h.return_number} not updated: ${res.error}`];
  } catch (e) {
    /* eslint-disable-next-line no-console -- the response carries it too; the log keeps a trace */
    console.error(`[dr-rack] ${deliveryReturnId}: racks not synced:`, e);
    return [`Racks not updated: ${e instanceof Error ? e.message : String(e)}`];
  }
}

/** 400 body when a return line names a rack that is not this company's; null when every rack is fine. */
export async function drRackRefusal(sb: any, companyId: number | null, items: ReadonlyArray<Record<string, unknown>>): Promise<{ error: string; message: string } | null> {
  const ids = items.map((it) => (typeof it.rackId === 'string' && it.rackId ? it.rackId : null));
  if (!ids.some(Boolean)) return null;
  if (companyId == null) return { error: 'company_required', message: 'Pick a company before choosing a rack.' };
  const bad = await racksNotInWarehouse(sb, companyId, null, ids);
  if (bad instanceof Error) return { error: 'rack_check_failed', message: `Could not check the racks: ${bad.message}` };
  return bad.length > 0 ? { error: 'rack_not_found', message: 'A line names a rack that does not exist in this company. Pick the rack again.' } : null;
}
