import type { OrderCostPart, OrderCostPo, OrderCostRow, OrderCostsData } from '../../vendor/scm/lib/order-costs-queries';
import { AMOUNT_COLUMN, PCT_COLUMN, type ReportSheet } from '../../vendor/scm/lib/report-sheet';
import { fmtDate, fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { periodText } from './product-changes-view';
import { periodLabel } from './reports/statementColumns';

/** 5500 as "55%". */
export const pctBpText = (bp: number): string => `${Number((bp / 100).toFixed(2))}%`;

/** What an empty cost box stands for: the line's %, or no cost. */
export const emptyCostText = (r: Pick<OrderCostRow, 'pctBp'>): string => (r.pctBp == null ? 'No cost' : pctBpText(r.pctBp));

/** The page's three parts (owner 2026-12-17, 「分开列出来」). */
export const PART_LABELS: Record<OrderCostPart, string> = { pct: 'Cost % products', sold: 'Sold, no cost', free: 'Free, no cost' };
export const ORDER_COST_PARTS: readonly OrderCostPart[] = ['pct', 'sold', 'free'];

/** The part in the address, else the first. */
export const partOf = (v: string | null): OrderCostPart => (v === 'sold' || v === 'free' ? v : 'pct');

/** One part's lines: on the second and third, the ones marked No cost needed only with Show marked, and only them.
 *  A line with a typed cost goes below the ones still to fill, and back up when it is cleared (owner 2026-12-18). */
export const rowsOfPart = (rows: readonly OrderCostRow[], part: OrderCostPart, showMarked: boolean): OrderCostRow[] =>
  rows.filter((r) => r.part === part && (part === 'pct' || (r.marked !== null) === showMarked))
    .sort((a, b) => Number(a.source === 'typed') - Number(b.source === 'typed'));

/** How many lines each part lists now, the marked ones left out. */
export const partCounts = (rows: readonly OrderCostRow[]): Record<OrderCostPart, number> => ({
  pct: rowsOfPart(rows, 'pct', false).length, sold: rowsOfPart(rows, 'sold', false).length, free: rowsOfPart(rows, 'free', false).length,
});

/** "No cost needed · Finance · 17/12/2026". */
export const markText = (r: OrderCostRow): string =>
  (r.marked ? ['No cost needed', r.marked.by, fmtDate(r.marked.at.slice(0, 10))].filter(Boolean).join(' · ') : '');

export const pctOfSelling = (costSen: number, sellingSen: number): number | null =>
  (sellingSen === 0 ? null : (costSen / sellingSen) * 100);

const digitsOf = (text: string): string => text.replace(/[,\s]/g, '');

/** Whether a cost box may hold this: an amount, or the start of one, up to two decimals. */
export const isCostText = (text: string): boolean => /^\d{0,7}(\.\d{0,2})?$/.test(digitsOf(text));

/** The amount in a cost box, null when there is none. */
export const amountOfText = (text: string): number | null => {
  const digits = digitsOf(text);
  return /\d/.test(digits) ? Math.round(Number(digits) * 100) : null;
};

/** What leaving a cost box saves: the amount typed, null to clear a typed cost (the line's % again, or no cost),
 *  undefined when nothing changed. */
export function costToSave(row: OrderCostRow, text: string): number | null | undefined {
  const typed = row.source === 'typed';
  if (digitsOf(text) === '') return typed ? null : undefined;
  const amount = amountOfText(text);
  if (amount === null || (amount === row.costSen && (typed || digitsOf(text) === (amount / 100).toFixed(2)))) return undefined;
  return amount;
}

/** The From column's words. */
export const sourceText = (r: OrderCostRow): string => {
  if (r.marked) return markText(r);
  if (r.source === 'typed') return 'Typed';
  if (r.source === 'pct' && r.pctBp != null) return `Product ${pctBpText(r.pctBp)}`;
  return r.source === 'fixed' && r.costSen !== 0 ? 'Fixed cost' : 'No cost';
};

export const poPriceText = (po: OrderCostPo | null): string => {
  if (!po) return '—';
  if (po.priceSen === 0) return 'No price';
  return po.currency === 'MYR' ? fmtSenPlain(po.priceSen) : `${po.currency} ${fmtSenPlain(po.priceSen)}`;
};

/** The PO price in an export: a figure Excel can add when it is one in ringgit, else its words. */
export const poPriceCell = (po: OrderCostPo | null): number | string | null =>
  (!po ? null : po.currency === 'MYR' && po.priceSen > 0 ? po.priceSen : poPriceText(po));

export const totalsOf = (rows: readonly OrderCostRow[]): { sellingSen: number; costSen: number; pct: number | null } => {
  const sellingSen = rows.reduce((a, r) => a + r.sellingSen, 0);
  const costSen = rows.reduce((a, r) => a + r.costSen, 0);
  return { sellingSen, costSen, pct: pctOfSelling(costSen, sellingSen) };
};

/** The dates picked, or with every date the months the orders run over. */
export function shownPeriod(range: { from: string; to: string }, rows: readonly OrderCostRow[]): string {
  if (range.from && range.to) return periodLabel(range.from, range.to);
  const days = rows.map((r) => r.soDate).sort();
  return days.length === 0 ? 'All dates' : periodText(days[0]!, days[days.length - 1]!);
}

/** The line under the title: "DINING TABLE TOP · product cost 55% · Nov 2026 – Dec 2026", or the part shown. */
export function orderCostsSubtitle(d: OrderCostsData, period: string, part: OrderCostPart, showMarked: boolean): string {
  if (part !== 'pct') return [`${PART_LABELS[part]}${showMarked ? ' · marked No cost needed' : ''}`, period].join(' · ');
  const products = d.products.length > 3
    ? [`${d.products.length} products on a cost %`]
    : d.products.map((p) => `${p.name} · product cost ${pctBpText(p.pctBp)}`);
  return [...products, period].join(' · ');
}

export const ORDER_COSTS_NOTES: Record<OrderCostPart, readonly string[]> = {
  pct: [
    "A cost typed here replaces the product's cost % on that order line and goes to the bottom of the list. Empty the box to go back to the %.",
    'It stays when the order is edited. Changing the line to another product clears it.',
    "PO price: the supplier's price on the purchase order raised for the line.",
  ],
  sold: [
    'Order lines the customer paid for that carry no cost. Service lines are not listed.',
    'Type the cost, or Finance presses No cost needed and the line leaves this list. Show marked lists those, with Undo.',
    'A typed cost goes to the bottom of the list and stays when the order is edited. Changing the line to another product clears it.',
  ],
  free: [
    'Order lines given at RM 0 that carry no cost, such as chairs and legs that come with a table top.',
    'Type the cost, or Finance presses No cost needed and the line leaves this list. Show marked lists those, with Undo.',
    'A typed cost goes to the bottom of the list and stays when the order is edited. Changing the line to another product clears it.',
  ],
};

const TEXT = (label: string) => ({ label, kind: 'text' as const, align: 'left' as const });

/** The item as listed: the remark of a line on a % (one product stands for many), else the code and the remark. */
export const itemText = (r: OrderCostRow): string =>
  (r.part === 'pct' ? r.remark ?? r.name : [r.itemCode || r.name, r.remark].filter(Boolean).join(' · '));

/** Excel, PDF and Print: the part as listed, with its total. */
export function orderCostsSheet(d: OrderCostsData, period: string, part: OrderCostPart, showMarked: boolean): ReportSheet {
  const rows = rowsOfPart(d.rows, part, showMarked);
  const t = totalsOf(rows);
  const typed = rows.filter((r) => r.source === 'typed').length;
  return {
    title: part === 'pct' ? 'Order costs' : `Order costs · ${PART_LABELS[part]}`,
    subtitle: `${orderCostsSubtitle(d, period, part, showMarked)} · RM`,
    meta: [
      { label: 'Dates', value: period },
      { label: 'Order lines', value: String(rows.length) },
      { label: 'Cost typed', value: `${typed} of ${rows.length}` },
    ],
    tables: [{
      labelHeader: 'Order',
      columns: [
        TEXT('Date'), { ...TEXT('Item'), width: 34 }, AMOUNT_COLUMN('Selling'), AMOUNT_COLUMN('PO price'), { ...TEXT('PO'), width: 22 },
        AMOUNT_COLUMN('Cost'), PCT_COLUMN('% of selling'), TEXT('From'),
      ],
      rows: [
        ...rows.map((r) => ({
          kind: 'row' as const, depth: 0, label: r.docNo,
          cells: [
            fmtDate(r.soDate), itemText(r), r.sellingSen, poPriceCell(r.po), r.po?.numbers.join(' ') ?? '',
            r.costSen, pctOfSelling(r.costSen, r.sellingSen), sourceText(r),
          ],
        })),
        { kind: 'total' as const, depth: 0, label: 'Total', cells: ['', '', t.sellingSen, '', '', t.costSen, t.pct, ''] },
      ],
    }],
  };
}
