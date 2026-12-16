// ----------------------------------------------------------------------------
// departmentPnlAllLines — All departments laid out as the company's P&L prints them,
// the Total only (owner 2026-12-03: 「all department 就和overall 一样先吧…就是每个account
// 的 detail」; 2026-12-04: 「all department 我只想看total，不要显示每个department的」):
// each block, its tree of accounts, its total; gross profit; … net profit. The charges
// between departments come out even in the Total, so they are no line of it. Pure: the
// server adds the departments up, this lays the lines out.
// ----------------------------------------------------------------------------

import type { MonthlyCell, MonthlyLine } from '../../vendor/scm/lib/report-monthly';
import type { AllTotals, DepartmentsAll, DeptBlock, DeptNode } from '../../vendor/scm/lib/department-queries';

/** The Total's key among All's figures. */
export const ALL_TOTAL = 'total';

/** What a line of All stands on: its block and the keys under it. */
export type AllLineOf = { block: DeptBlock; keys: string[] };
export type AllLaidOut = { lines: MonthlyLine[]; of: ReadonlyMap<string, AllLineOf> };

const BLOCKS: ReadonlyArray<{ block: DeptBlock; title: string; total: string; sum: keyof AllTotals }> = [
  { block: 'tradingIncome', title: 'Trading income', total: 'Total income', sum: 'tradingIncomeSen' },
  { block: 'costOfSales', title: 'Cost of sales', total: 'Total cost of sales', sum: 'costOfSalesSen' },
  { block: 'otherIncome', title: 'Other income', total: 'Total other income', sum: 'otherIncomeSen' },
  { block: 'expenses', title: 'Expenses', total: 'Total expenses', sum: 'expensesSen' },
  { block: 'taxation', title: 'Taxation', total: 'Total taxation', sum: 'taxationSen' },
];

const leafKeys = (n: DeptNode): string[] => (n.kind === 'account' ? [n.key ?? n.code ?? n.id] : n.children.flatMap(leafKeys));
const comesToNothing = (n: DeptNode): boolean => (n.kind === 'account'
  ? !n.cells?.[ALL_TOTAL] && Object.values(n.cells ?? {}).some((v) => v !== 0)
  : n.children.length > 0 && n.children.every(comesToNothing));
const pctOf = (sen: number, base: number): number | null => (base === 0 ? null : Math.round((sen / base) * 1000) / 10);

/** Whether a reply has All's shape (an older server sends each department's summary instead). */
export const isAllLaidOut = (p: Partial<DepartmentsAll>): boolean => Array.isArray(p.columns) && p.blocks != null && p.totals != null;

/** All's lines: the Total's figure in each line's cell, an empty one left out; a % of the
    company's sales beside. */
export function allLines(p: DepartmentsAll): AllLaidOut {
  const base = p.totals[ALL_TOTAL]?.tradingIncomeSen ?? 0;
  const cellsOf = (v: number | undefined): Partial<Record<string, MonthlyCell>> =>
    (v ? { [ALL_TOTAL]: { amountSen: v, pct: pctOf(v, base) } } : {});
  const totalOf = (sum: keyof AllTotals) => cellsOf(p.totals[ALL_TOTAL]?.[sum]);
  const lines: MonthlyLine[] = [];
  const of = new Map<string, AllLineOf>();
  const fixed = (id: string, label: string, kind: MonthlyLine['kind'], cells: MonthlyLine['cells'], drill = false) => {
    lines.push({ id, label, kind, depth: 0, cells, ...(drill ? { drill: true } : {}) });
  };
  const tree = (block: DeptBlock, nodes: readonly DeptNode[], depth: number) => {
    for (const n of nodes) {
      if (comesToNothing(n)) continue;
      const id = `${block}|${n.id}`;
      lines.push({
        id, label: n.label, kind: n.kind === 'account' ? 'row' : n.kind === 'subtotal' ? 'net' : n.kind, depth,
        cells: cellsOf(n.cells?.[ALL_TOTAL]),
        ...(n.code ? { code: n.code } : {}),
        ...(n.totalLabel ? { totalLabel: n.totalLabel } : {}),
      });
      of.set(id, { block, keys: leafKeys(n) });
      tree(block, n.children, depth + 1);
    }
  };
  const block = (b: (typeof BLOCKS)[number]) => {
    const nodes = p.blocks[b.block];
    fixed(`blk:${b.block}`, b.title, 'block', {});
    tree(b.block, nodes, 1);
    fixed(`tot:${b.block}`, b.total, 'total', totalOf(b.sum), true);
    of.set(`tot:${b.block}`, { block: b.block, keys: nodes.flatMap(leafKeys) });
  };
  block(BLOCKS[0]!);
  block(BLOCKS[1]!);
  fixed('net:gross', 'GROSS PROFIT', 'net', totalOf('grossProfitSen'));
  block(BLOCKS[2]!);
  block(BLOCKS[3]!);
  if (p.blocks.taxation.length > 0) {
    fixed('net:pbt', 'PROFIT BEFORE TAX', 'net', totalOf('profitBeforeTaxSen'));
    block(BLOCKS[4]!);
  }
  fixed('net:net', 'NET PROFIT', 'net', totalOf('netProfitSen'));
  return { lines, of };
}

/** All by month (owner 2026-12-08: 「为什么all department 没有by month?」): each read's Total in a
    column of its own — the range's, then each month's — every line any read has, in the place the
    first read to have it gives it (an account that nets to nothing over the range still shows in
    its months); each % is of its own column's sales. */
export function allLinesBy(reads: ReadonlyArray<{ key: string; p: DepartmentsAll }>): AllLaidOut {
  const lines: MonthlyLine[] = [];
  const at = new Map<string, MonthlyLine>();
  const of = new Map<string, AllLineOf>();
  for (const { key, p } of reads) {
    const laid = allLines(p);
    let prev: string | null = null;
    for (const l of laid.lines) {
      let line = at.get(l.id);
      if (!line) {
        line = { ...l, cells: {} };
        at.set(l.id, line);
        const after = prev === null ? -1 : lines.findIndex((x) => x.id === prev);
        lines.splice(after + 1, 0, line);
      }
      const cell = l.cells[ALL_TOTAL];
      if (cell) line.cells[key] = cell;
      prev = l.id;
    }
    for (const [id, o] of laid.of) if (!of.has(id)) of.set(id, o);
  }
  return { lines, of };
}
