import { scopeToCompanyId } from './companyScope';
import { fillBlankItemGroups } from './sku-category';

export type PiDraftLine = {
  id: string;
  grn_item_id: string | null;
  item_code: string | null;
  material_kind: string | null;
  item_group: string | null;
};

/**
 * A draft about to be confirmed gets a second look at its lines with no product
 * group: the product may have been added after the line was saved. What is found
 * is stored, so the bill can be split by account (acc/item-group-split).
 */
export async function storeBlankPiLineGroups(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number,
  lines: readonly PiDraftLine[],
): Promise<void> {
  const rows = lines.map((l) => ({ ...l }));
  await fillBlankItemGroups(sb, rows, companyId);
  for (const [i, r] of rows.entries()) {
    if (!r.item_group || r.item_group === lines[i]?.item_group) continue;
    const { error } = await scopeToCompanyId(
      sb.from('purchase_invoice_items').update({ item_group: r.item_group }).eq('id', r.id), companyId);
    // eslint-disable-next-line no-console -- the confirm goes on: posting names the line that still has no group
    if (error) console.error('[pi-line-groups] group not stored:', r.id, error.message);
  }
}
