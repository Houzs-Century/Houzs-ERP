// ----------------------------------------------------------------------------
// report-monthly — a Finance report month by month (owner 2026-09-14, docs/bugs/0916:
// 我还有就是能看每个月的 … his sample: 累计 leftmost, then the newest month on the
// left and older months to the right, a % toggle). Every report page already
// draws ONE period on its layout; the monthly view asks the same endpoint once
// per column — the cumulative range first, then each month — and lays the
// answers side by side. Nothing new is computed here: a column IS the report
// for that period, so a month's figure can never disagree with the single-
// period screen for the same month. The balance sheet has no cumulative
// column: a month's column is the balance as at that month's end.
//
// A column's tree may differ from the next (a category prints only when
// something under it did), so the columns are MERGED by line id: the union
// of every column's lines, each kept where its own column had it, a cell
// left empty where a column never printed the line.
// ----------------------------------------------------------------------------

import type { PnlBlock, PnlLaid, PnlTotals } from '../../shared/report-laying';
import type { LaidNode, SettleDeposit } from './report-layout';
import { blockShows, flattenLaid } from './report-layout';
import { guardFormula } from '../../../lib/csv';
import { AUTOCOUNT_LINE_ID, AUTOCOUNT_LINE_LABEL, balanceParts, withAutoCountLine, type RpColumn, type RpReport } from './rp-report-queries';

/** One line of a report as one column printed it. */
export type FlatLine = {
  id: string;
  label: string;
  kind: 'block' | 'category' | 'row' | 'unassigned' | 'total' | 'net' | 'memo';
  drill?: boolean;
  depth: number;
  amountSen: number;
  pct: number | null;
  code?: string;
  caption?: string;
  totalLabel?: string;
  sd?: SettleDeposit;
  /** The P&L: the block the line is of, where the layout has it in another. */
  home?: PnlBlock;
};

export type MonthlyCell = { amountSen: number; pct: number | null; sd?: SettleDeposit; title?: string };
export type MonthlyLine = Omit<FlatLine, 'amountSen' | 'pct' | 'sd'> & {
  cells: Partial<Record<string, MonthlyCell>>;
  spans?: Partial<Record<string, number>>;
  hint?: string;
};

export type MonthColumn = { key: string; label: string; from: string; to: string; cumulative: boolean };


const pad = (n: number): string => String(n).padStart(2, '0');

/** The last day of a month, YYYY-MM → YYYY-MM-DD. */
export const monthEnd = (ym: string): string => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ym}-${pad(last)}`;
};
export const monthStartOf = (ym: string): string => `${ym}-01`;

/** The month `back` months before `ym` (0 = itself). */
export const monthBefore = (ym: string, back: number): string => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 - back, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
};

/** `count` months ending at `latest`, NEWEST FIRST — the owner's column order. */
export const monthsBack = (latest: string, count: number): string[] =>
  Array.from({ length: Math.max(1, count) }, (_, i) => monthBefore(latest, i));

/** A month as the app writes dates — MM/YYYY (no month names on the desktop
    app, the owner's own rule; dd/mm/yyyy everywhere else). */
export const monthLabel = (ym: string): string => {
  const [y, m] = ym.split('-');
  return y && m ? `${m}/${y}` : ym;
};

/** The columns of a monthly view: the cumulative range first (unless the
    report has none — the balance sheet), then the months newest → oldest. */
export const monthColumns = (latest: string, count: number, withCumulative: boolean): MonthColumn[] => {
  const months = monthsBack(latest, count);
  const oldest = months[months.length - 1]!;
  const cols: MonthColumn[] = months.map((ym) => ({ key: ym, label: monthLabel(ym), from: monthStartOf(ym), to: monthEnd(ym), cumulative: false }));
  if (withCumulative) {
    cols.unshift({ key: 'cumulative', label: `Cumulative ${monthLabel(oldest)} – ${monthLabel(latest)}`, from: monthStartOf(oldest), to: monthEnd(latest), cumulative: true });
  }
  return cols;
};


/** A laid tree as flat lines, one level below `depth` — the tree's own ids. */
export const treeLines = (nodes: LaidNode[], depth = 1): FlatLine[] =>
  flattenLaid(nodes, depth).map(({ node, depth: d }) => ({
    id: node.id, label: node.label, kind: node.kind === 'account' ? 'row' : node.kind === 'subtotal' ? 'net' : node.kind, depth: d, amountSen: node.amountSen, pct: node.pct,
    ...(node.code ? { code: node.code } : {}),
    ...(node.totalLabel ? { totalLabel: node.totalLabel } : {}),
    ...(node.sd ? { sd: node.sd } : {}),
    ...(node.home ? { home: node.home } : {}),
  }));

export const fixedLine = (id: string, label: string, kind: FlatLine['kind'], amountSen: number, pct: number | null): FlatLine =>
  ({ id, label, kind, depth: 0, amountSen, pct });

/** Puts a line one column alone has into the merged list: behind the line before it in that column, and behind the rest of
 *  the group that line stands in where the new one stands outside it. */
export function putBehind<L extends { id: string; depth: number }>(merged: L[], prevId: string | null, line: L): void {
  let at = merged.findIndex((x) => x.id === prevId) + 1;
  while (at > 0 && at < merged.length && merged[at]!.depth > line.depth) at += 1;
  merged.splice(at, 0, line);
}

/**
 * Merge the columns' lines into one list: the union by id, every line kept
 * where its own column first had it. The spine is the first column (the
 * cumulative range, which carries whatever any month carried unless it
 * cancelled out); a line another column has and the spine lacks goes
 * behind the line before it there (`putBehind`).
 */
export function mergeColumns(columns: Array<{ key: string; lines: FlatLine[] }>): MonthlyLine[] {
  const out: MonthlyLine[] = [];
  const at = new Map<string, MonthlyLine>();
  for (const col of columns) {
    let prevId: string | null = null;
    for (const l of col.lines) {
      let line = at.get(l.id);
      if (!line) {
        line = { id: l.id, label: l.label, kind: l.kind, depth: l.depth, cells: {}, ...(l.drill ? { drill: true } : {}), ...(l.code ? { code: l.code } : {}), ...(l.caption ? { caption: l.caption } : {}), ...(l.totalLabel ? { totalLabel: l.totalLabel } : {}), ...(l.home ? { home: l.home } : {}) };
        at.set(l.id, line);
        putBehind(out, prevId, line);
      }
      line.cells[col.key] = { amountSen: l.amountSen, pct: l.pct, ...(l.sd ? { sd: l.sd } : {}) };
      prevId = l.id;
    }
  }
  return out;
}

/** The lines a level shows: a line prints while its depth is within the
    level; the fixed lines (depth 0) always do. */
export const monthlyLinesAtLevel = (lines: MonthlyLine[], level: number | 'all'): MonthlyLine[] =>
  level === 'all' ? lines : lines.filter((l) => l.depth <= level);

export const monthlyDepth = (lines: MonthlyLine[]): number => lines.reduce((d, l) => Math.max(d, l.depth), 0);


type PnlLike = {
  layout: { baseSen: number | null } & PnlLaid;
  totals: Omit<PnlTotals, 'profitBeforeTaxSen' | 'taxationSen'> & Partial<Pick<PnlTotals, 'profitBeforeTaxSen' | 'taxationSen'>>;
};

/** % of a base, one decimal, null when the base is nothing — the server's rounding (report-layout `pctOf`). */
export const pctOfBase = (sen: number, base: number | null): number | null => (base === null || base === 0 ? null : Math.round((sen / base) * 1000) / 10);

const blockTree = (key: string, nodes: LaidNode[]): FlatLine[] => treeLines(nodes).map((l) => (l.kind === 'unassigned' ? { ...l, id: `${l.id}:${key}` } : l));

/** The P&L as the screen prints it: block, its tree, its total; gross; … net. Every block's Unassigned has an id of its own:
    the columns are merged by the lines' ids (`mergeColumns`), and two blocks' under one id would be one line. */
export const pnlLines = (r: PnlLike): FlatLine[] => {
  const b = r.layout.baseSen;
  const block = (key: string, title: string, nodes: LaidNode[], totalLabel: string, totalSen: number): FlatLine[] => [
    fixedLine(`blk:${key}`, title, 'block', 0, null),
    ...blockTree(key, nodes),
    fixedLine(`tot:${key}`, totalLabel, 'total', totalSen, pctOfBase(totalSen, b)),
  ];
  const t = r.totals;
  return [
    ...block('tradingIncome', 'Trading income', r.layout.tradingIncome, 'Total income', t.tradingIncomeSen),
    ...block('costOfSales', 'Cost of sales', r.layout.costOfSales, 'Total cost of sales', t.costOfSalesSen),
    fixedLine('net:gross', 'GROSS PROFIT', 'net', t.grossProfitSen, pctOfBase(t.grossProfitSen, b)),
    ...block('otherIncome', 'Other income', r.layout.otherIncome, 'Total other income', t.otherIncomeSen),
    ...block('expenses', 'Expenses', r.layout.expenses, 'Total expenses', t.expensesSen),
    ...(blockShows(r.layout, 'taxation') ? [
      fixedLine('net:pbt', 'PROFIT BEFORE TAX', 'net', t.profitBeforeTaxSen ?? t.netProfitSen, pctOfBase(t.profitBeforeTaxSen ?? t.netProfitSen, b)),
      ...block('taxation', 'Taxation', r.layout.taxation, 'Total taxation', t.taxationSen ?? 0),
    ] : []),
    fixedLine('net:net', 'NET PROFIT', 'net', t.netProfitSen, pctOfBase(t.netProfitSen, b)),
  ];
};

type BsLike = {
  layout: { baseSen: number | null; assets: LaidNode[]; liabilities: LaidNode[]; equity: LaidNode[] };
  totals: { assetsSen: number; liabilitiesSen: number; equitySen: number; earningsSen: number; checkSen: number };
};

/** The balance sheet as the screen prints it — every % of that column's total assets. */
export const balanceSheetLines = (r: BsLike): FlatLine[] => {
  const b = r.layout.baseSen;
  const block = (key: string, title: string, nodes: LaidNode[], totalLabel: string, totalSen: number): FlatLine[] => [
    fixedLine(`blk:${key}`, title, 'block', 0, null),
    ...blockTree(key, nodes),
    fixedLine(`tot:${key}`, totalLabel, 'total', totalSen, pctOfBase(totalSen, b)),
  ];
  const t = r.totals;
  return [
    ...block('assets', 'Assets', r.layout.assets, 'Total assets', t.assetsSen),
    ...block('liabilities', 'Liabilities', r.layout.liabilities, 'Total liabilities', t.liabilitiesSen),
    ...block('equity', 'Equity', r.layout.equity, 'Total equity', t.equitySen),
    fixedLine('row:earnings', 'Current period earnings', 'row', t.earningsSen, pctOfBase(t.earningsSen, b)),
    fixedLine('net:check', t.checkSen === 0 ? 'BALANCED' : 'OUT OF BALANCE', 'net', t.checkSen === 0 ? t.assetsSen : t.checkSen, t.checkSen === 0 ? pctOfBase(t.assetsSen, b) : null),
  ];
};

type RpLike = {
  columns: RpColumn[];
  opening: Record<string, number>;
  layout: { tree: LaidNode[]; inSen: number; outSen: number };
  totals: { openingTotalSen: number; receiptsTotalSen: number; paymentsTotalSen: number; closingTotalSen: number; closing: Record<string, number> };
  autoCount?: RpReport['autoCount'];
};

/** The Cash Flow as lines, the Total column only: each top category as a
    block, its tree, its own subtotal line; a running subtotal as a bold
    line; then Cash surplus / (deficit) (its % of the receipts), Balance b/f and Balance c/f last
    (owner 2026-09-18: b/f and c/f at the foot). % of the side's total. */
export const rpLines = (r: RpLike): FlatLine[] => {
  const t = r.totals;
  const out: FlatLine[] = [];
  const withSd = (l: FlatLine, n: LaidNode): FlatLine => (n.sd ? { ...l, sd: n.sd } : l);
  for (const n of r.layout.tree) {
    if (n.kind === 'subtotal') { out.push(withSd(fixedLine(n.id, n.label, 'net', n.amountSen, null), n)); continue; }
    out.push(fixedLine(`blk:${n.id}`, n.label, 'block', 0, null));
    out.push(...treeLines(n.children));
    out.push(withSd(fixedLine(`tot:${n.id}`, n.totalLabel ?? `Total ${n.label}`, 'total', n.amountSen, n.pct), n));
  }
  out.push(fixedLine('net:surplus', 'Cash surplus / (deficit)', 'net', t.receiptsTotalSen - t.paymentsTotalSen, pctOfBase(t.receiptsTotalSen - t.paymentsTotalSen, t.receiptsTotalSen)));
  /* Each balance in two parts, the banks and the card money not yet in the bank (owner 2026-11-05). */
  const parts = (id: string, per: Record<string, number>, total: number) =>
    balanceParts(r, id, per, total).map((p): FlatLine => ({ id: p.id, label: p.label, kind: 'row', depth: 1, amountSen: p.sen, pct: null }));
  out.push(fixedLine('bal:opening', 'Balance b/f', 'total', t.openingTotalSen, null));
  out.push(...parts('bal:opening', r.opening, t.openingTotalSen));
  out.push(fixedLine('bal:closing', 'Balance c/f', 'net', t.closingTotalSen, null));
  out.push(...parts('bal:closing', t.closing, t.closingTotalSen));
  return withAutoCountLine(r, out, (depth, sen): FlatLine => ({ id: AUTOCOUNT_LINE_ID, label: AUTOCOUNT_LINE_LABEL, kind: 'memo', depth, amountSen: sen, pct: null, drill: true }));
};


const csvCell = (raw: string): string => {
  const s = guardFormula(raw);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The monthly table as CSV — the same lines and columns the screen shows,
    amounts or %, indented by depth. */
export const monthlyCsv = (title: string, columns: MonthColumn[], lines: MonthlyLine[], showPct: boolean, fmt: (sen: number) => string, fmtPct: (pct: number | null) => string): string => {
  const head = [title, ...columns.map((c) => c.label)];
  const rows = lines.map((l) => [
    `${'  '.repeat(Math.max(0, l.depth - 1))}${l.label}`,
    ...columns.map((c) => {
      const cell = l.cells[c.key];
      if (!cell || l.kind === 'block') return '';
      return showPct ? fmtPct(cell.pct) : fmt(cell.amountSen);
    }),
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
};
