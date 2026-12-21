// ----------------------------------------------------------------------------
// cashFlowSplit — the Cash Flow's Settlement / Deposit view (owner 2026-11-09, his
// Receipt & Payment workbook: 「houzs 的cash flow 我想要这样呈现…就是一行settlement一行
// deposit」). The By month reads, laid out his way: Total leftmost and whole (its % of
// the side beside it), then each month, newest first, as two columns under the
// month's name — Settlement, Deposit; with the forecast on, each of the month's columns
// (Actual, Orders & bills, P&L forecast) as those two under the month and its own name,
// a month's kept together on paper. The server says how each line splits (LaidNode
// sd: a group's parts in the layout, a customer's payment by its own kind); a line it
// did not split prints one figure across its month's two columns, as his workbook
// merges them. A running subtotal that splits gets its two figures added up on a quiet
// line under it (his "Net operation surplus"). Nothing is computed here but placement.
// ----------------------------------------------------------------------------

import type { RpDocTotals } from '../../../vendor/scm/lib/rp-report-queries';
import type { StatementColumn, StatementLine } from './statementColumns';

export type SplitPart = 'S' | 'D';
export const SETTLEMENT_LABEL = 'Settlement';
export const DEPOSIT_LABEL = 'Deposit';
/** The line under a split running subtotal: its two figures added up. */
export const SPLIT_SUM_LABEL = 'Settlement + Deposit';

/** A month's Settlement or Deposit column. */
export const splitKey = (month: string, part: SplitPart): string => `${month}:${part}`;

/** Total as it is; each month as Settlement then Deposit under the month's name (the
    month's own small line — "to 09/11/2026 *" on the month still running — on the heading),
    Settlement marked petrol and Deposit gold (owner 2026-11-10: 做好看一点). */
export function splitColumns(months: StatementColumn[]): StatementColumn[] {
  return months.flatMap((c): StatementColumn[] => {
    if (c.kind !== 'period') return [c];
    const group = { key: c.key, label: c.group ? `${c.group.label} · ${c.label}` : c.label, ...(c.sub ? { sub: c.sub } : {}) };
    return (['S', 'D'] as const).map((part) => ({
      key: splitKey(c.key, part), label: part === 'S' ? SETTLEMENT_LABEL : DEPOSIT_LABEL, kind: 'period', from: c.from, to: c.to, pct: false, group,
      mark: part === 'S' ? 'petrol' : 'gold', ...(c.group ? { printTogether: c.group.key } : {}),
    }));
  });
}

export const DOC_TOTALS_ID = 'ref:docs';
export const DOC_TOTALS_LABEL = 'For reference: SI total / SO total';
export const DOC_TOTALS_HINT = 'Settlement column: sales invoices dated in the month (not draft or cancelled). '
  + 'Deposit column: sales orders dated in the month (not draft or cancelled). For reference only, not part of any total.';

const howMany = (n: number, what: string): string => `${n.toLocaleString('en-US')} ${what}${n === 1 ? '' : 's'}`;

/** The view's first line (owner 2026-12-03: at the very top, above each month's Settlement its sales
    invoice total, above its Deposit its sales order total; Excel and PDF carry it too): each figure
    names its count on hover, Total stays blank, and as a memo line it reads muted and opens nothing.
    No total, % or check reads it. Null while no month's read carries the figures. */
export function docTotalsLine(months: StatementColumn[], byMonth: Partial<Record<string, { docTotals?: RpDocTotals }>>): StatementLine | null {
  const cells: StatementLine['cells'] = {};
  for (const m of months) {
    const t = m.kind === 'period' ? byMonth[m.key]?.docTotals : undefined;
    if (!t) continue;
    cells[splitKey(m.key, 'S')] = { amountSen: t.siSen, pct: null, title: howMany(t.siCount, 'sales invoice') };
    cells[splitKey(m.key, 'D')] = { amountSen: t.soSen, pct: null, title: howMany(t.soCount, 'sales order') };
  }
  if (Object.keys(cells).length === 0) return null;
  return { id: DOC_TOTALS_ID, label: DOC_TOTALS_LABEL, hint: DOC_TOTALS_HINT, kind: 'memo', depth: 0, cells };
}

/** The By month lines (merged by id, a month's cell carrying the server's split) laid on
    the split columns: Total whole; a month the server split fills both of its columns (a
    nil share no figure); a month it left whole prints one figure across both; a month
    without the line has one empty cell across — or an empty cell in each column when the
    line splits in another month. The table leaves a month's empty cells blank (owner
    2026-11-10: the dashes made it busy); Total keeps its dash. */
export function splitLines(merged: StatementLine[], months: StatementColumn[]): StatementLine[] {
  const periods = months.filter((c) => c.kind === 'period');
  const wholes = months.filter((c) => c.kind !== 'period');
  const place = (l: StatementLine, pctInTotal: boolean): StatementLine => {
    const cells: StatementLine['cells'] = {};
    const spans: Partial<Record<string, number>> = {};
    for (const c of wholes) {
      const cell = l.cells[c.key];
      if (cell) cells[c.key] = { amountSen: cell.amountSen, pct: pctInTotal ? cell.pct : null };
    }
    const splits = periods.some((m) => l.cells[m.key]?.sd);
    for (const m of periods) {
      const cell = l.cells[m.key];
      const settle = splitKey(m.key, 'S');
      if (cell?.sd) {
        if (cell.sd.settlementSen !== 0) cells[settle] = { amountSen: cell.sd.settlementSen, pct: null };
        if (cell.sd.depositSen !== 0) cells[splitKey(m.key, 'D')] = { amountSen: cell.sd.depositSen, pct: null };
        continue;
      }
      if (cell) cells[settle] = { amountSen: cell.amountSen, pct: null };
      if (cell || !splits) spans[settle] = 2;
    }
    const out: StatementLine = { ...l, cells };
    delete out.spans;
    return Object.keys(spans).length > 0 ? { ...out, spans } : out;
  };
  const out: StatementLine[] = [];
  for (const l of merged) {
    if (l.kind === 'block') { out.push({ ...l, cells: {} }); continue; }
    out.push(place(l, true));
    if (l.kind === 'net' && periods.some((m) => l.cells[m.key]?.sd)) {
      const whole = Object.fromEntries(Object.entries(l.cells).map(([k, c]) => [k, c && { amountSen: c.amountSen, pct: null }]));
      out.push(place({ id: `${l.id}:sum`, label: SPLIT_SUM_LABEL, kind: 'memo', depth: l.depth + 1, cells: whole }, false));
    }
  }
  return out;
}
