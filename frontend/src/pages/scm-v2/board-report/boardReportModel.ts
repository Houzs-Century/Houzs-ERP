import type { LaidNode } from '../../../vendor/scm/lib/report-layout';
import type { DashboardPeriod } from '../../../vendor/scm/lib/dashboard-queries';
import type { AgingReportData } from '../../../vendor/scm/lib/aging-queries';
import type { FairSoResponse, FairSoRow } from '../../../vendor/scm/lib/fair-report-queries';
import {
  fixedLine, mergeColumns, monthBefore, monthlyDepth, monthlyLinesAtLevel, monthsBack, pctOfBase, treeLines,
  type FlatLine, type MonthlyLine,
} from '../../../vendor/scm/lib/report-monthly';
import { fmtSenPlain } from '../../../../../shared/src/vendor/shared/format';

/** What one read of the report came to: still in the queue, not read (and why), or the answer. */
export type Reading<T> = { state: 'waiting' } | { state: 'failed'; reason: string } | { state: 'ready'; data: T };

/** One figure as a page prints it. `outside`: the month has nothing in the books, which is not a zero. */
export type Cell = { kind: 'value'; value: number } | { kind: 'waiting' } | { kind: 'unread' } | { kind: 'outside' } | { kind: 'none' };
export type Unit = 'sen' | 'pct' | 'ratio' | 'count' | 'days';

export const BOARD_MONTHS = 12;

/** The finished months a board report can be read for, newest first. */
export const finishedMonths = (today: string): string[] => monthsBack(monthBefore(today.slice(0, 7), 1), BOARD_MONTHS);

/** The month in the address when it is one of the finished ones, else the last finished month. */
export const boardMonth = (asked: string | null, today: string): string => {
  const months = finishedMonths(today);
  return asked !== null && months.includes(asked) ? asked : months[0]!;
};

export const valueCell = (value: number | null | undefined): Cell => (value === null || value === undefined ? { kind: 'none' } : { kind: 'value', value });

/** A figure out of a read: the read's own state where it is not ready. */
export const cellOf = <T>(r: Reading<T>, pick: (data: T) => Cell | number | null | undefined): Cell => {
  if (r.state === 'waiting') return { kind: 'waiting' };
  if (r.state === 'failed') return { kind: 'unread' };
  const got = pick(r.data);
  return typeof got === 'object' && got !== null ? got : valueCell(got);
};

const plainCount = (n: number): string => n.toLocaleString('en-MY', { maximumFractionDigits: 1 });

/** A value in its unit: 1,234.56 with a loss in brackets, 12.3%, 1.25, 1,234, 4.5 days. */
export const fmtUnit = (value: number, unit: Unit): string => {
  if (unit === 'sen') return fmtSenPlain(value);
  if (unit === 'pct') return `${value.toFixed(1)}%`;
  if (unit === 'ratio') return value.toFixed(2);
  return unit === 'days' ? `${plainCount(value)} days` : plainCount(value);
};

const CELL_WORDS: Record<Exclude<Cell['kind'], 'value'>, string> = {
  waiting: 'reading…', unread: 'not read', outside: 'not in the books', none: '—',
};

export const cellText = (c: Cell, unit: Unit): string => (c.kind === 'value' ? fmtUnit(c.value, unit) : CELL_WORDS[c.kind]);

const signed = (gap: number, places: number): string => {
  const said = Math.abs(gap).toFixed(places);
  if (Number(said) === 0) return said;
  return `${gap > 0 ? '+' : '-'}${said}`;
};

/** What moved between two figures: a % of the earlier one, percentage points between two percentages, a plain difference between two ratios. */
export const changeText = (now: Cell, then: Cell, unit: Unit): string => {
  if (now.kind !== 'value' || then.kind !== 'value') return '—';
  const gap = now.value - then.value;
  if (unit === 'pct') return `${signed(gap, 1)} pts`;
  if (unit === 'ratio') return signed(gap, 2);
  const pct = pctOfBase(gap, Math.abs(then.value));
  return pct === null ? '—' : `${signed(pct, 1)}%`;
};

const anyFigure = (xs: ReadonlyArray<number | null | undefined>): boolean => xs.some((x) => x !== null && x !== undefined && x !== 0);

/** Whether the ledger holds anything for the month. A month before the books opened answers zero everywhere. */
export const inBooks = (p: DashboardPeriod | undefined): p is DashboardPeriod => {
  if (!p) return false;
  const { actual: a, cashFlow: c, balanceSheet: b } = p;
  return anyFigure([
    a?.salesSen, a?.costOfSalesSen, a?.otherIncomeSen, a?.expensesSen, a?.taxationSen, a?.netProfitSen,
    c?.inSen, c?.outSen, c?.openingSen, c?.closingSen, b?.assetsSen, b?.liabilitiesSen, b?.equitySen,
  ]);
};

/** A month's figure from the dashboard's read, or why there is none. */
export const periodCell = (r: Reading<DashboardPeriod[]>, month: string, pick: (p: DashboardPeriod) => number | null | undefined): Cell =>
  cellOf(r, (periods) => {
    const p = periods.find((x) => x.key === month);
    return inBooks(p) ? pick(p) : { kind: 'outside' };
  });

/** The dashboard's cash flow as the lines of the Cash Flow report: a block per top group, its tree, its total. */
export const cashLines = (tree: LaidNode[]): FlatLine[] => tree.flatMap((n) => (n.kind === 'subtotal'
  ? [fixedLine(n.id, n.label, 'net', n.amountSen, null)]
  : [fixedLine(`blk:${n.id}`, n.label, 'block', 0, null), ...treeLines(n.children), fixedLine(`tot:${n.id}`, n.totalLabel ?? `Total ${n.label}`, 'total', n.amountSen, n.pct)]));

export type StatementColumn = { key: string; label: string; reading: Reading<{ lines: FlatLine[]; baseSen: number | null }> };

/** The columns that were read, side by side by line. */
export const statementLines = (columns: StatementColumn[]): MonthlyLine[] =>
  mergeColumns(columns.flatMap((c) => (c.reading.state === 'ready' ? [{ key: c.key, lines: c.reading.data.lines }] : [])));

const largest = (l: MonthlyLine): number => Object.values(l.cells).reduce((m, c) => Math.max(m, Math.abs(c?.amountSen ?? 0)), 0);

const foldInto = (block: string, folded: MonthlyLine[], bases: Partial<Record<string, number | null>>): MonthlyLine => {
  if (folded.length === 1) return folded[0]!;
  const cells: MonthlyLine['cells'] = {};
  for (const l of folded) {
    for (const [key, c] of Object.entries(l.cells)) {
      if (c) cells[key] = { amountSen: (cells[key]?.amountSen ?? 0) + c.amountSen, pct: null };
    }
  }
  for (const [key, c] of Object.entries(cells)) {
    if (c) cells[key] = { amountSen: c.amountSen, pct: pctOfBase(c.amountSen, bases[key] ?? null) };
  }
  return { id: `other:${block}`, label: `Other (${folded.length} lines)`, kind: 'row', depth: 1, cells };
};

const withLargestGroupsOpened = (lines: MonthlyLine[], level: number, room: number): MonthlyLine[] => {
  const under = new Map<string, MonthlyLine[]>();
  let group: MonthlyLine | null = null;
  for (const l of lines) {
    if (l.depth <= level) group = l.depth === level ? l : null;
    else if (group && l.depth === level + 1) under.set(group.id, [...(under.get(group.id) ?? []), l]);
  }
  let left = room - monthlyLinesAtLevel(lines, level).length;
  const extra = new Set<string>();
  for (const g of lines.filter((l) => under.has(l.id)).sort((a, b) => largest(b) - largest(a))) {
    const own = under.get(g.id) ?? [];
    if (own.length > left) continue;
    left -= own.length;
    own.forEach((l) => extra.add(l.id));
  }
  return lines.filter((l) => l.depth <= level || extra.has(l.id));
};

/** The most detail that fits in `room` lines. Where even the top groups are too many, the smallest of a block go into one
    "Other" line, so every block still adds up to its total and nothing is dropped. */
export function fitLines(lines: MonthlyLine[], room: number, bases: Partial<Record<string, number | null>>): { lines: MonthlyLine[]; summarised: boolean } {
  const deepest = monthlyDepth(lines);
  for (let level = deepest; level >= 1; level -= 1) {
    const shown = monthlyLinesAtLevel(lines, level);
    if (shown.length <= room) return { lines: level < deepest ? withLargestGroupsOpened(lines, level, room) : shown, summarised: level < deepest };
  }
  const top = monthlyLinesAtLevel(lines, 1);
  const blockOf = new Map<string, string>();
  let block = '';
  for (const l of top) {
    if (l.kind === 'block') block = l.id;
    if (l.depth === 1) blockOf.set(l.id, block);
  }
  const folded = new Set<string>();
  const height = (): number => top.length - folded.size + new Set([...folded].map((id) => blockOf.get(id))).size;
  for (const l of top.filter((x) => x.depth === 1).sort((a, b) => largest(a) - largest(b))) {
    if (height() <= room) break;
    folded.add(l.id);
  }
  const out: MonthlyLine[] = [];
  let rest: MonthlyLine[] = [];
  for (const l of top) {
    if (folded.has(l.id)) { rest.push(l); continue; }
    if (l.depth === 0 && rest.length > 0) {
      out.push(foldInto(blockOf.get(rest[0]!.id) ?? '', rest, bases));
      rest = [];
    }
    out.push(l);
  }
  return { lines: out, summarised: true };
}

export type SalesDimension = 'venue' | 'branding' | 'salesperson';
export type SalesGroup = { key: string; name: string; orders: number; sen: number; beforeSen: number | null };
export type SalesTable = { rows: SalesGroup[]; total: Omit<SalesGroup, 'key' | 'name'> };

const UNNAMED: Record<SalesDimension, string> = { venue: 'No showroom on the order', branding: 'No brand on the order', salesperson: 'No salesperson on the order' };
const nameKey = (s: string | null): string => (s ?? '').trim().replace(/\s+/g, ' ').toUpperCase();

const grouped = (rows: FairSoRow[], by: SalesDimension): Map<string, { name: string; orders: number; sen: number }> => {
  const out = new Map<string, { name: string; orders: number; sen: number }>();
  for (const r of rows) {
    const key = nameKey(r[by]);
    const g = out.get(key) ?? { name: key === '' ? UNNAMED[by] : (r[by] ?? '').trim().replace(/\s+/g, ' '), orders: 0, sen: 0 };
    out.set(key, { name: g.name, orders: g.orders + 1, sen: g.sen + r.amount_sen });
  }
  return out;
};

/** The month's orders by showroom, brand or salesperson, the largest first, the ones past `room` together as "Other".
    `before` is the month before's answer, null where that was not read. The totals are the report's own. */
export const salesTable = (now: FairSoResponse, before: FairSoResponse | null, by: SalesDimension, room: number): SalesTable => {
  const nowBy = grouped(now.rows, by);
  const beforeBy = before ? grouped(before.rows, by) : null;
  const keys = [...new Set([...nowBy.keys(), ...(beforeBy?.keys() ?? [])])];
  const all = keys.map((key): SalesGroup => ({
    key,
    name: nowBy.get(key)?.name ?? beforeBy?.get(key)?.name ?? UNNAMED[by],
    orders: nowBy.get(key)?.orders ?? 0,
    sen: nowBy.get(key)?.sen ?? 0,
    beforeSen: beforeBy ? (beforeBy.get(key)?.sen ?? 0) : null,
  })).sort((a, b) => b.sen - a.sen || (b.beforeSen ?? 0) - (a.beforeSen ?? 0));
  return {
    rows: foldTail(all, room, (rest) => ({
      key: 'other', name: `Other (${rest.length})`,
      orders: rest.reduce((s, r) => s + r.orders, 0), sen: rest.reduce((s, r) => s + r.sen, 0),
      beforeSen: beforeBy ? rest.reduce((s, r) => s + (r.beforeSen ?? 0), 0) : null,
    })),
    total: { orders: now.summary.orders, sen: now.summary.total_amount_sen, beforeSen: before?.summary.total_amount_sen ?? null },
  };
};

/** The first rows as they are and everything after them as one row, so the rows still add up to the total. */
export const foldTail = <T>(rows: T[], room: number, together: (rest: T[]) => T): T[] =>
  (rows.length <= room ? rows : [...rows.slice(0, room - 1), together(rows.slice(room - 1))]);

export type OwedRow = { key: string; name: string; balanceSen: number; cells: number[]; unappliedSen: number };

/** Who owes the most (or is owed the most), the rest together as "Other". */
export const owedRows = (r: AgingReportData, room: number): OwedRow[] => {
  const all = r.rows.map((x): OwedRow => ({ key: x.key, name: x.name, balanceSen: x.balanceSen, cells: x.cells, unappliedSen: x.unappliedSen }))
    .sort((a, b) => b.balanceSen - a.balanceSen);
  return foldTail(all, room, (rest) => ({
    key: 'other', name: `Other (${rest.length})`,
    balanceSen: rest.reduce((s, x) => s + x.balanceSen, 0),
    cells: r.totals.cells.map((_, i) => rest.reduce((s, x) => s + (x.cells[i] ?? 0), 0)),
    unappliedSen: rest.reduce((s, x) => s + x.unappliedSen, 0),
  }));
};
