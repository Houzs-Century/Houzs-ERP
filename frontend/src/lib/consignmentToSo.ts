import type { SoCopySource } from './soCopyLines';

export type LoanerSourceKind = 'cn' | 'co';

export const SO_FROM_CONSIGNMENT_PARAM: Record<LoanerSourceKind, string> = {
  cn: 'fromConsignmentNote',
  co: 'fromConsignmentOrder',
};

export const TRANSFER_TO_SO_LABEL = 'Transfer to Sales Order';

/** New Sales Order seeded from a Consignment Note (by id) or Consignment Order (by doc no). */
export function soFromConsignmentPath(kind: LoanerSourceKind, key: string): string {
  return `/scm/sales-orders/new?${SO_FROM_CONSIGNMENT_PARAM[kind]}=${encodeURIComponent(key)}`;
}

/** Which consignment document, if any, the new Sales Order page was opened from. */
export function consignmentSourceOf(params: URLSearchParams): { kind: LoanerSourceKind; key: string } | null {
  const cn = params.get(SO_FROM_CONSIGNMENT_PARAM.cn);
  if (cn) return { kind: 'cn', key: cn };
  const co = params.get(SO_FROM_CONSIGNMENT_PARAM.co);
  if (co) return { kind: 'co', key: co };
  return null;
}

/** A document that is cancelled or still a draft has nothing to sell on. */
export function canTransferToSo(status: string | null | undefined): boolean {
  const s = (status ?? '').toUpperCase();
  return s !== '' && s !== 'CANCELLED' && s !== 'DRAFT';
}

type ConsignmentHeader = SoCopySource & { state?: string | null; notes?: string | null };

/** The customer a Consignment Note / Order seeds; a CN keeps its state in `state`. */
export function consignmentHeaderSource(kind: LoanerSourceKind, h: ConsignmentHeader): SoCopySource {
  if (kind === 'co') return h;
  return { ...h, customer_state: h.customer_state ?? h.state ?? null, note: h.note ?? h.notes ?? null };
}

type ConsignmentItem = {
  id: string;
  item_code?: string | null;
  item_group?: string | null;
  description?: string | null;
  uom?: string | null;
  qty?: number | null;
  unit_price_sen?: number | null;
  discount_sen?: number | null;
  unit_cost_sen?: number | null;
  variants?: Record<string, unknown> | null;
  remark?: string | null;
  notes?: string | null;
  cancelled?: boolean | null;
};

export type ConsignmentSeedLine = {
  loanerLineId: string;
  itemCode: string;
  itemGroup: string;
  description: string;
  uom: string;
  qty: number;
  unitPriceSen: number;
  priceAuthored: boolean;
  discountSen: number;
  unitCostSen: number;
  variants: Record<string, unknown>;
  remark: string;
};

/**
 * The lines a Sales Order takes from a loaner: every live line not yet serving a
 * Sales Order. A loaner lent at RM 0 leaves the price to the catalog rather
 * than selling at zero.
 */
export function consignmentSeedLines(items: readonly ConsignmentItem[], linkedLineIds: ReadonlySet<string>): ConsignmentSeedLine[] {
  return items
    .filter((it) => !it.cancelled && !linkedLineIds.has(it.id) && (it.item_code ?? '').trim() !== '')
    .map((it) => {
      const price = Number(it.unit_price_sen ?? 0);
      return {
        loanerLineId: it.id,
        itemCode: it.item_code ?? '',
        itemGroup: it.item_group ?? 'others',
        description: it.description ?? '',
        uom: it.uom ?? 'UNIT',
        qty: Number(it.qty ?? 1),
        unitPriceSen: price,
        priceAuthored: price > 0,
        discountSen: Number(it.discount_sen ?? 0),
        unitCostSen: Number(it.unit_cost_sen ?? 0),
        variants: it.variants ?? {},
        remark: it.remark ?? it.notes ?? '',
      };
    });
}

/**
 * Pair each saved SO line with the loaner line it was seeded from: same position
 * among the saved lines and the same item code (the rule staged photos use), so
 * a reordered or edited line is never linked to the wrong goods.
 */
export function backLinkPairs(
  savedDraftLines: ReadonlyArray<{ itemCode: string; loanerLineId?: string | null }>,
  savedItems: ReadonlyArray<{ id: string; item_code: string }>,
): Array<{ loanerLineId: string; soItemId: string }> {
  const out: Array<{ loanerLineId: string; soItemId: string }> = [];
  savedDraftLines.forEach((l, i) => {
    if (!l.loanerLineId || i >= savedItems.length) return;
    const saved = savedItems[i];
    if (saved.item_code !== l.itemCode) return;
    out.push({ loanerLineId: l.loanerLineId, soItemId: saved.id });
  });
  return out;
}

/** The distinct Sales Orders a loaner's lines already serve, in line order. */
export function linkedSoDocNos(lines: ReadonlyArray<{ soDocNo: string | null }>): string[] {
  return [...new Set(lines.map((l) => l.soDocNo).filter((x): x is string => !!x))];
}

export type ConsignmentSoMenuItem = { label: string; onClick: () => void };

/** The list right-click entry: open the Sales Order(s) the loaner already serves, else Transfer to Sales Order. */
export function consignmentSoMenuItems(
  row: { status?: string | null; linked_so_doc_nos?: readonly string[] | null },
  onTransfer: () => void,
  onOpenSo: (soDocNo: string) => void,
): ConsignmentSoMenuItem[] {
  const linked = row.linked_so_doc_nos ?? [];
  if (linked.length > 0) return linked.map((no) => ({ label: `Open Sales Order ${no}`, onClick: () => onOpenSo(no) }));
  return canTransferToSo(row.status) ? [{ label: TRANSFER_TO_SO_LABEL, onClick: onTransfer }] : [];
}

/** The Sales Order a loaner serves, opened from its document. */
export const linkedSoPath = (soDocNo: string): string => `/scm/sales-orders/${encodeURIComponent(soDocNo)}`;
