// ----------------------------------------------------------------------------
// grn-unlinked-po-lines — the receiving side of the same back door.
//
// Owner, 2026-08-04, after the delivery-side duplicate was confirmed: "包括 GR
// 那边也是". He is right, and the shape is identical:
//
//   scm.grns.purchase_order_id            names a PO
//   scm.grn_items.purchase_order_item_id  is NULLABLE
//
// A GRN line with no purchase_order_item_id still writes the inventory IN —
// postGrnAndRollup moves stock from the GRN's own lines — but it feeds no PO
// line's received_qty rollup, so the over-receipt guard cannot see it. The
// manual New-GRN path says so itself: "Lines with no purchase_order_item_id
// (free / manual receipts) are uncapped."
//
// Uncapped is correct for a genuinely free receipt — a sample, a supplier
// freebie, stock found on the floor. It is not correct for receiving a PO's OWN
// material without ticking that PO line off, which lets the same delivery be
// received twice and the stock go up twice.
//
// SAME RULE AS THE DELIVERY SIDE (do-unlinked-so-lines), and deliberately so —
// one definition of "the same item", one shape of refusal:
//
//   header names no PO             -> nothing to bypass, allowed (unchanged)
//   material is NOT on the named PO -> genuinely free receipt, allowed (unchanged)
//   material IS on the named PO     -> REFUSED: link it, and tick the qty off
//
// The pure predicate lives in do-unlinked-so-lines and is shared; only the
// vocabulary and the lookup differ.
// ----------------------------------------------------------------------------

import {
  findUnlinkedSoItemLines,
  itemCodeKey,
  readParentCodes,
  type ParentCodes,
  type UnlinkedCandidate,
  type UnlinkedScan,
} from './do-unlinked-so-lines';

export type UnlinkedPoOffender = {
  lineRef: string;
  itemCode: string;
  qty: number;
  poNumber: string;
  fullyReceived: boolean;
};

async function fullyReceivedCodesOf(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped service client every scm route uses
  sb: any,
  purchaseOrderId: string,
): Promise<Set<string>> {
  const { data, error } = await sb.from('purchase_order_items').select('item_code, qty, received_qty').eq('purchase_order_id', purchaseOrderId);
  if (error) return new Set();
  const remaining = new Map<string, number>();
  for (const r of (data ?? []) as Array<{ item_code: string | null; qty: number | null; received_qty: number | null }>) {
    const k = itemCodeKey(r.item_code);
    remaining.set(k, (remaining.get(k) ?? 0) + Math.max(0, Number(r.qty ?? 0) - Number(r.received_qty ?? 0)));
  }
  return new Set([...remaining].filter(([, left]) => left <= 0).map(([k]) => k));
}

/** Every item_code the named Purchase Order orders. Empty when the GRN has
 *  no parent PO, which is the legitimate free-receipt case. */
export function poMaterialCodesOf(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  purchaseOrderId: string | null | undefined,
): Promise<ParentCodes> {
  return readParentCodes(sb, {
    table: 'purchase_order_items',
    select: 'item_code',
    codeColumn: 'item_code',
    parentColumn: 'purchase_order_id',
    parentId: purchaseOrderId,
  });
}

/**
 * Which posted GRN lines receive one of the named PO's own materials while
 * carrying no purchase_order_item_id?
 *
 * `poNumber` is carried only for the message — the lookup is by id, because the
 * GRN header holds a real foreign key rather than the free text the delivery
 * side has to live with.
 */
export async function findUnlinkedPoLines(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  purchaseOrderId: string | null | undefined,
  poNumber: string | null | undefined,
  lines: UnlinkedCandidate[],
): Promise<UnlinkedScan<UnlinkedPoOffender>> {
  if (!String(purchaseOrderId ?? '').trim()) return { ok: true, offenders: [] };
  if (!lines.some((l) => !l.soItemId)) return { ok: true, offenders: [] };

  const [codes, fetchedNo] = await Promise.all([
    poMaterialCodesOf(sb, purchaseOrderId),
    String(poNumber ?? '').trim()
      ? Promise.resolve(String(poNumber).trim())
      : sb.from('purchase_orders').select('po_number').eq('id', purchaseOrderId).maybeSingle()
          .then((r: { data?: { po_number?: string | null } | null }) => r?.data?.po_number ?? ''),
  ]);
  if (!codes.ok) return codes;
  const label = String(fetchedNo ?? '').trim() || String(purchaseOrderId);
  const found = findUnlinkedSoItemLines(label, lines, codes.codes);
  if (found.length === 0) return { ok: true, offenders: [] };
  const full = await fullyReceivedCodesOf(sb, String(purchaseOrderId));
  return {
    ok: true,
    offenders: found.map((o) => ({
      lineRef: o.lineRef,
      itemCode: o.itemCode,
      qty: o.qty,
      poNumber: label,
      fullyReceived: full.has(itemCodeKey(o.itemCode)),
    })),
  };
}

const nameCodes = (codes: string[]): string =>
  codes.length > 1 ? `${codes[0]} and ${codes.length - 1} more` : codes[0] ?? '';

export function unlinkedPoLinesResponse(offenders: UnlinkedPoOffender[]) {
  const po = offenders[0]?.poNumber ?? '';
  const open = [...new Set(offenders.filter((o) => !o.fullyReceived).map((o) => o.itemCode))];
  const full = [...new Set(offenders.filter((o) => o.fullyReceived).map((o) => o.itemCode))];
  const message = open.length > 0
    ? `${nameCodes(open)} ${open.length > 1 ? 'are' : 'is'} on ${po}. Use "From Purchase Order" to add ${open.length > 1 ? 'them' : 'it'}.`
    : `${nameCodes(full)} on ${po} ${full.length > 1 ? 'are' : 'is'} already fully received. For extra units, raise a PO Amendment or create a separate GRN without a PO.`;
  return { error: 'unlinked_po_lines', message, poNumber: po, offenders };
}
