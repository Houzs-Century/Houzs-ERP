// ----------------------------------------------------------------------------
// departmentPnlAllLines — All departments laid out as the Overall P&L prints them (owner
// 2026-12-03: 「all department 就和overall 一样先吧…就是每个account的 detail」): each
// block, its tree of accounts, its total; gross profit; … net profit — a figure per
// department and the Total in each line's cells. The charges between departments
// are a block of their own before the profit: - in the department paying, + in the
// one paid, 0 in the Total. Pure: the server splits, this lays the lines out.
// ----------------------------------------------------------------------------

import type { MonthlyCell, MonthlyLine } from '../../vendor/scm/lib/report-monthly';
import type { AllTotals, BetweenRow, DepartmentsAll, DeptBlock, DeptNode } from '../../vendor/scm/lib/department-queries';

/** The Total's key among All's columns. */
export const ALL_TOTAL = 'total';

/** What a line of All stands on: its block (or the charges between departments) and the keys under it. */
export type AllLineOf = { block: DeptBlock | 'between'; keys: string[] };
export type AllLaidOut = { lines: MonthlyLine[]; of: ReadonlyMap<string, AllLineOf> };

const BLOCKS: ReadonlyArray<{ block: DeptBlock; title: string; total: string; sum: keyof AllTotals }> = [
  { block: 'tradingIncome', title: 'Trading income', total: 'Total income', sum: 'tradingIncomeSen' },
  { block: 'costOfSales', title: 'Cost of sales', total: 'Total cost of sales', sum: 'costOfSalesSen' },
  { block: 'otherIncome', title: 'Other income', total: 'Total other income', sum: 'otherIncomeSen' },
  { block: 'expenses', title: 'Expenses', total: 'Total expenses', sum: 'expensesSen' },
  { block: 'taxation', title: 'Taxation', total: 'Total taxation', sum: 'taxationSen' },
];

const leafKeys = (n: DeptNode): string[] => (n.kind === 'account' ? [n.key ?? n.code ?? n.id] : n.children.flatMap(leafKeys));
const pctOf = (sen: number, base: number): number | null => (base === 0 ? null : Math.round((sen / base) * 1000) / 10);

/** Whether a reply has All's shape (an older server sends each department's summary instead). */
export const isAllLaidOut = (p: Partial<DepartmentsAll>): boolean => Array.isArray(p.columns) && p.blocks != null && p.totals != null;

/** All's lines: every column's figure in each line's cells, an empty one left out; a % of the
    company's sales (the Total's) beside. A charge between departments shows its 0 in the Total. */
export function allLines(p: DepartmentsAll): AllLaidOut {
  const keys = [...p.columns.map((c) => c.key), ALL_TOTAL];
  const base = p.totals[ALL_TOTAL]?.tradingIncomeSen ?? 0;
  const cellsOf = (get: (key: string) => number | undefined, totalShows: boolean): Partial<Record<string, MonthlyCell>> => {
    const out: Partial<Record<string, MonthlyCell>> = {};
    for (const k of keys) {
      const v = get(k) ?? 0;
      if (v !== 0 || (totalShows && k === ALL_TOTAL)) out[k] = { amountSen: v, pct: pctOf(v, base) };
    }
    return out;
  };
  const totalOf = (sum: keyof AllTotals, totalShows = false) => cellsOf((k) => p.totals[k]?.[sum], totalShows);
  const lines: MonthlyLine[] = [];
  const of = new Map<string, AllLineOf>();
  const fixed = (id: string, label: string, kind: MonthlyLine['kind'], cells: MonthlyLine['cells'], drill = false) => {
    lines.push({ id, label, kind, depth: 0, cells, ...(drill ? { drill: true } : {}) });
  };
  const tree = (block: DeptBlock | 'between', nodes: readonly DeptNode[], depth: number, totalShows: boolean) => {
    for (const n of nodes) {
      const id = `${block}|${n.id}`;
      lines.push({
        id, label: n.label, kind: n.kind === 'account' ? 'row' : n.kind === 'subtotal' ? 'net' : n.kind, depth,
        cells: cellsOf((k) => n.cells?.[k], totalShows),
        ...(n.code ? { code: n.code } : {}),
        ...(n.totalLabel ? { totalLabel: n.totalLabel } : {}),
      });
      of.set(id, { block, keys: leafKeys(n) });
      tree(block, n.children, depth + 1, totalShows);
    }
  };
  const block = (b: (typeof BLOCKS)[number]) => {
    const nodes = p.blocks[b.block];
    fixed(`blk:${b.block}`, b.title, 'block', {});
    tree(b.block, nodes, 1, false);
    fixed(`tot:${b.block}`, b.total, 'total', totalOf(b.sum), true);
    of.set(`tot:${b.block}`, { block: b.block, keys: nodes.flatMap(leafKeys) });
  };
  block(BLOCKS[0]!);
  block(BLOCKS[1]!);
  fixed('net:gross', 'GROSS PROFIT', 'net', totalOf('grossProfitSen'));
  block(BLOCKS[2]!);
  block(BLOCKS[3]!);
  if (p.between.length > 0) {
    fixed('blk:between', 'Charges between departments', 'block', {});
    tree('between', p.between, 1, true);
    fixed('tot:between', 'Total charges between departments', 'total', totalOf('betweenSen', true));
  }
  if (p.blocks.taxation.length > 0) {
    fixed('net:pbt', 'PROFIT BEFORE TAX', 'net', totalOf('profitBeforeTaxSen'));
    block(BLOCKS[4]!);
  }
  fixed('net:net', 'NET PROFIT', 'net', totalOf('netProfitSen'));
  return { lines, of };
}

/** A charge's figure in one column month by month: + where it is paid, - where it pays; null elsewhere. */
export function chargeCells(row: BetweenRow, column: string): Record<string, number> | null {
  const sign = row.payee === column ? 1 : row.payer === column ? -1 : 0;
  if (sign === 0) return null;
  return Object.fromEntries(Object.entries(row.months).map(([m, v]) => [m, sign * v] as const));
}
