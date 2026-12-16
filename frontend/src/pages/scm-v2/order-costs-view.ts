import type { OrderCostPo, OrderCostRow, OrderCostsData } from '../../vendor/scm/lib/order-costs-queries';
import { AMOUNT_COLUMN, PCT_COLUMN, type ReportSheet } from '../../vendor/scm/lib/report-sheet';
import { fmtDate, fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { periodText } from './product-changes-view';
import { periodLabel } from './reports/statementColumns';

/** 5500 as "55%". */
export const pctBpText = (bp: number): string => `${Number((bp / 100).toFixed(2))}%`;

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

/** What leaving a cost box saves: the amount typed, null for the product's cost % again, undefined when nothing changed. */
export function costToSave(row: OrderCostRow, text: string): number | null | undefined {
  const typed = row.source === 'typed';
  if (digitsOf(text) === '') return typed ? null : undefined;
  const amount = amountOfText(text);
  if (amount === null || (amount === row.costSen && (typed || digitsOf(text) === (amount / 100).toFixed(2)))) return undefined;
  return amount;
}

/** The From column's words. */
export const sourceText = (r: OrderCostRow): string => {
  if (r.source === 'typed') return 'Typed';
  if (r.source === 'pct') return `Product ${pctBpText(r.pctBp)}`;
  return r.costSen === 0 ? 'No cost' : 'Fixed cost';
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

/** The line under the title: "DINING TABLE TOP · product cost 55% · Nov 2026 – Dec 2026". */
export function orderCostsSubtitle(d: OrderCostsData, period: string): string {
  const products = d.products.length > 3
    ? [`${d.products.length} products on a cost %`]
    : d.products.map((p) => `${p.name} · product cost ${pctBpText(p.pctBp)}`);
  return [...products, period].join(' · ');
}

export const ORDER_COSTS_NOTES: readonly string[] = [
  "A cost typed here replaces the product's cost % on that order line. Empty the box to go back to the %.",
  'It stays when the order is edited. Changing the line to another product clears it.',
  "PO price: the supplier's price on the purchase order raised for the line.",
];

const TEXT = (label: string) => ({ label, kind: 'text' as const, align: 'left' as const });

/** Excel, PDF and Print: the orders as listed, with their total. */
export function orderCostsSheet(d: OrderCostsData, period: string): ReportSheet {
  const t = totalsOf(d.rows);
  const typed = d.rows.filter((r) => r.source === 'typed').length;
  return {
    title: 'Order costs',
    subtitle: `${orderCostsSubtitle(d, period)} · RM`,
    meta: [
      { label: 'Dates', value: period },
      { label: 'Order lines', value: String(d.rows.length) },
      { label: 'Cost typed', value: `${typed} of ${d.rows.length}` },
    ],
    tables: [{
      labelHeader: 'Order',
      columns: [
        TEXT('Date'), { ...TEXT('Item'), width: 34 }, AMOUNT_COLUMN('Selling'), AMOUNT_COLUMN('PO price'), { ...TEXT('PO'), width: 22 },
        AMOUNT_COLUMN('Cost'), PCT_COLUMN('% of selling'), TEXT('From'),
      ],
      rows: [
        ...d.rows.map((r) => ({
          kind: 'row' as const, depth: 0, label: r.docNo,
          cells: [
            fmtDate(r.soDate), r.remark ?? r.name, r.sellingSen, poPriceCell(r.po), r.po?.numbers.join(' ') ?? '',
            r.costSen, pctOfSelling(r.costSen, r.sellingSen), sourceText(r),
          ],
        })),
        { kind: 'total' as const, depth: 0, label: 'Total', cells: ['', '', t.sellingSen, '', '', t.costSen, t.pct, ''] },
      ],
    }],
  };
}
