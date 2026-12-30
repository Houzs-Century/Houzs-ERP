import { SCM_SYSTEM_STAFF_ID } from '../middleware/auth';
import { buildVariantSummary } from '../shared';
import { lineDiscountShare } from '../shared/line-discount-share';
import { normalizePhone } from '../shared/phone';
import { salesOrderRefOf } from '../../../../shared/src/lib/customer-ref';
import { carriedPhotoUrls } from './do-item-row';
import { pendingItemsNote } from './do-pending-note';
import type { DeliverableLine } from './so-deliverable-remaining';
import { soPlannedDeliveryDate } from './so-to-do-fields';
import { soDoAddress2Unasked } from '../shared/so-after-do-edit';

type SoHead = Record<string, unknown>;

/** The open purchase order a line is tied to, from the lorry DO's own binding rule. */
export type DraftBinding = { poNumber: string; strictBatch: boolean; variantKey: string };

/** One parcel, checked and ready to write. `lines` are in SO order. */
export type DraftParcel = {
  doId: string;
  doNumber: string;
  warehouseId: string;
  docNos: string[];
  firstHead: SoHead;
  addressHead: SoHead;
  lines: Array<{ line: DeliverableLine; qty: number; takenEarlier: number; binding: DraftBinding | null }>;
};

const phone = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? (normalizePhone(v) ?? v) : null);
const orNull = (v: unknown): unknown => v ?? null;

/** Who the DO goes to and where, from the SO staff chose. Also written alone when staff change that choice. */
export const draftAddressRow = (to: SoHead) => ({
  debtor_name: orNull(to.debtor_name),
  address1: orNull(to.address1),
  address2: soDoAddress2Unasked(to),
  city: orNull(to.city),
  state: orNull(to.customer_state),
  customer_state: orNull(to.customer_state),
  customer_country: orNull(to.customer_country),
  postcode: orNull(to.postcode),
  phone: phone(to.phone),
  email: orNull(to.email),
  building_type: orNull(to.building_type),
  emergency_contact_name: orNull(to.emergency_contact_name),
  emergency_contact_phone: phone(to.emergency_contact_phone),
  emergency_contact_relationship: orNull(to.emergency_contact_relationship),
});

/**
 * The `delivery_orders` row of one parcel. Same fields as Convert to DO
 * (`createDoFromSoLinesHandler`); who and where come from `addressHead`, the SO
 * staff chose. `pickedQty` is the whole request's quantity per SO line, so goods
 * in a sibling parcel are not listed as still pending.
 */
export function draftHeaderRow(p: DraftParcel, companyId: number, today: string, soLines: Iterable<DeliverableLine>, pickedQty: ReadonlyMap<string, number>) {
  const { firstHead: so } = p;
  const planned = soPlannedDeliveryDate(so);
  const ownLines = [...soLines].filter((l) => p.docNos.includes(l.docNo));
  return {
    id: p.doId,
    company_id: companyId,
    do_number: p.doNumber,
    delivery_type: 'POSTAGE',
    status: 'DRAFT',
    is_dropship: false,
    warehouse_id: p.warehouseId,
    so_doc_no: so.doc_no,
    debtor_code: orNull(so.debtor_code),
    ...draftAddressRow(p.addressHead),
    do_date: today,
    expected_delivery_at: planned ?? today,
    customer_delivery_date: planned ?? today,
    salesperson_id: orNull(so.salesperson_id),
    agent: orNull(so.agent),
    customer_type: orNull(so.customer_type),
    branding: orNull(so.branding),
    venue: orNull(so.venue),
    venue_id: orNull(so.venue_id),
    ref: p.docNos.length > 1 ? `Merged from ${[...p.docNos].sort().join(', ')}` : (salesOrderRefOf(so) || null),
    sales_location: orNull(so.sales_location),
    currency: so.currency ?? 'MYR',
    note: pendingItemsNote(ownLines, pickedQty),
    created_by: SCM_SYSTEM_STAFF_ID,
  };
}

/**
 * The `delivery_order_items` rows of one parcel. `takenEarlier` is what earlier
 * parcels of the request took of the same SO line, so the line's discount adds up
 * to the sen over the parcels.
 */
export function draftLineRows(p: DraftParcel, companyId: number, photos: Map<string, string[]>) {
  const planned = soPlannedDeliveryDate(p.firstHead);
  return p.lines.map(({ line, qty, takenEarlier, binding }, lineNo) => {
    const discount = lineDiscountShare(line.discountSen, line.qty, line.qty - line.remaining + takenEarlier, qty);
    const total = Math.max(0, qty * line.unitPriceSen - discount);
    const cost = qty * line.unitCostSen;
    return {
      delivery_order_id: p.doId,
      company_id: companyId,
      line_no: lineNo,
      so_item_id: line.soItemId,
      photo_urls: carriedPhotoUrls(photos, line.soItemId),
      item_code: line.itemCode,
      item_group: line.itemGroup,
      description: line.description,
      description2: buildVariantSummary(line.itemGroup ?? '', (line.variants as Record<string, unknown> | null) ?? null) || line.description2 || null,
      uom: line.uom ?? 'UNIT',
      qty,
      m3_milli: 0,
      unit_price_sen: line.unitPriceSen,
      discount_sen: discount,
      line_total_sen: total,
      unit_cost_sen: line.unitCostSen,
      line_cost_sen: cost,
      line_margin_sen: total - cost,
      variants: line.variants ?? null,
      line_delivery_date: planned,
      gap_inches: line.gapInches,
      divan_height_inches: line.divanHeightInches,
      divan_price_sen: line.divanPriceSen,
      leg_height_inches: line.legHeightInches,
      leg_price_sen: line.legPriceSen,
      custom_specials: line.customSpecials ?? null,
      line_suffix: line.lineSuffix,
      special_order_price_sen: line.specialOrderPriceSen,
      committed_po_batch_no: binding?.poNumber ?? null,
      committed_variant_key: binding ? binding.variantKey : null,
      committed_batch_strict: binding?.strictBatch === true,
    };
  });
}
