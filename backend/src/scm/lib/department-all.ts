// ----------------------------------------------------------------------------
// department-all — All departments (owner 2026-12-03: 「我希望overall actual 和
// department （all department）actual 应该一样」, 「就是每个account的 detail」): the
// Overall P&L's rows, every account on its tree, a column per department, then the
// Total. A department's column is its own P&L's months added up (deptLines), so its
// page shows the same profit; the charges between departments are rows of their own,
// - in the department paying, + in the one paid, even in the Total. In Actual over
// several months the opening and closing stock are the range's, as the Overall P&L
// reads them (a page reads each month's own), so the Total is the Overall P&L line by
// line. Pure: the route reads, this lays out.
// ----------------------------------------------------------------------------

import { layOutBlock, type LaidLine, type LaidNode, type LayoutItem } from '../../acc/report-layout';
import { columnPart, type BetweenRow, type DeptColumn } from './department-columns';
import { PNL_BLOCKS, type DeptCells, type DeptLines, type Estimated, type PnlBlock } from './department-pnl';

/** The Total's key among the columns' figures. */
export const ALL_TOTAL = 'total';

/** A column's P&L in a few figures; net = gross + other income - expenses + between - taxation. */
export type AllTotals = {
  tradingIncomeSen: number; costOfSalesSen: number; grossProfitSen: number; otherIncomeSen: number; expensesSen: number;
  betweenSen: number; profitBeforeTaxSen: number; taxationSen: number; netProfitSen: number;
};
/** Every node's figure per column (and `total`) in `cells`, an empty one left out. */
export type AllView = {
  blocks: Record<PnlBlock, LaidNode[]>;
  between: LaidNode[];
  totals: Record<string, AllTotals>;
  estimated: Record<string, Estimated>;
};

/** Actual over several months: the stock engine's lines for the whole range, each split as the
    P&L's own line is, in place of the months' own opening and closing stock. */
export type RangeStock = { codes: ReadonlySet<string>; lines: ReadonlyArray<{ code: string; name: string; cells: DeptCells }> };

const sumOf = (cells: Record<string, number> | undefined): number => Object.values(cells ?? {}).reduce((a, b) => a + b, 0);
const put = (into: Record<string, number>, key: string, v: number): void => {
  if (v === 0) return;
  const next = (into[key] ?? 0) + v;
  if (next === 0) delete into[key]; else into[key] = next;
};
const withTotal = (cells: Record<string, number>): Record<string, number> => {
  const t = sumOf(cells);
  return t === 0 ? { ...cells } : { ...cells, [ALL_TOTAL]: t };
};
const keysOf = (columns: readonly DeptColumn[]): string[] => [...columns, ALL_TOTAL];
const sumNodes = (nodes: readonly LaidNode[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const n of nodes) for (const [k, v] of Object.entries(n.cells ?? {})) out[k] = (out[k] ?? 0) + v;
  return out;
};

/** `figures`: the orders' product groups as the company has them (node ids), so a company selling
    in two departments keeps one order; empty = as the columns bring them. */
export function buildAllView(input: {
  columns: readonly DeptColumn[];
  figures: readonly string[];
  lines: ReadonlyMap<DeptColumn, DeptLines>;
  between: readonly BetweenRow[];
  stock: RangeStock | null;
  moved: ReadonlySet<string>;
  layout: Readonly<Record<string, readonly LayoutItem[]>>;
  companyId: number;
}): AllView {
  const blocks = {} as Record<PnlBlock, LaidNode[]>;
  const blockSum = {} as Record<PnlBlock, Record<string, number>>;
  const figureRank = new Map(input.figures.map((id, i) => [id, i] as const));
  for (const { block } of PNL_BLOCKS) {
    const lines = new Map<string, { code: string; name: string; label?: string; key?: string; cells: Record<string, number> }>();
    const figures = new Map<string, { node: LaidNode; cells: Record<string, number> }>();
    for (const col of input.columns) {
      const b = input.lines.get(col)?.blocks[block];
      if (!b) continue;
      for (const l of b.lines) {
        if (block === 'costOfSales' && input.stock?.codes.has(l.code)) continue;
        const key = l.key ?? l.code;
        const cur = lines.get(key) ?? { code: l.code, name: l.name, ...(l.label ? { label: l.label } : {}), ...(l.key ? { key: l.key } : {}), cells: {} };
        put(cur.cells, col, sumOf(l.cells));
        lines.set(key, cur);
      }
      for (const f of b.figures) {
        const cur = figures.get(f.id) ?? { node: f, cells: {} };
        put(cur.cells, col, sumOf(f.cells));
        figures.set(f.id, cur);
      }
    }
    if (block === 'costOfSales' && input.stock) {
      for (const st of input.stock.lines) {
        const cur = lines.get(st.code) ?? { code: st.code, name: st.name, cells: {} };
        for (const col of input.columns) put(cur.cells, col, columnPart(col, block, st, input.moved));
        lines.set(st.code, cur);
      }
    }
    const laid: LaidLine[] = [...lines.values()].filter((l) => Object.keys(l.cells).length > 0).map((l) => ({
      code: l.code, name: l.name, ...(l.label ? { label: l.label } : {}), ...(l.key ? { key: l.key } : {}), cells: withTotal(l.cells), amountSen: sumOf(l.cells),
    }));
    const figs: LaidNode[] = [...figures.values()].filter((f) => Object.keys(f.cells).length > 0)
      .sort((a, b) => (figureRank.get(a.node.id) ?? figureRank.size) - (figureRank.get(b.node.id) ?? figureRank.size))
      .map(({ node, cells }) => ({ ...node, cells: withTotal(cells), amountSen: sumOf(cells), pct: null, children: [] }));
    blocks[block] = [...layOutBlock([...(input.layout[block] ?? [])] as LayoutItem[], laid, input.companyId, null), ...figs];
    blockSum[block] = sumNodes(blocks[block]);
  }

  const betweenBy = new Map<string, { node: LaidNode; cells: Record<string, number> }>();
  for (const col of input.columns) {
    for (const n of input.lines.get(col)?.between ?? []) {
      const cur = betweenBy.get(n.id) ?? { node: n, cells: {} };
      put(cur.cells, col, sumOf(n.cells));
      betweenBy.set(n.id, cur);
    }
  }
  const rank = new Map(input.between.map((r, i) => [r.id, i] as const));
  const between: LaidNode[] = [...betweenBy.values()].filter((x) => Object.keys(x.cells).length > 0)
    .sort((a, b) => (rank.get(a.node.id) ?? rank.size) - (rank.get(b.node.id) ?? rank.size))
    .map(({ node, cells }) => ({ ...node, cells: withTotal(cells), amountSen: sumOf(cells), pct: null, children: [] }));
  const betweenSum = sumNodes(between);

  const totals: Record<string, AllTotals> = {};
  for (const key of keysOf(input.columns)) {
    const v = (b: PnlBlock) => blockSum[b][key] ?? 0;
    const grossProfitSen = v('tradingIncome') - v('costOfSales');
    const betweenSen = betweenSum[key] ?? 0;
    const profitBeforeTaxSen = grossProfitSen + v('otherIncome') - v('expenses') + betweenSen;
    totals[key] = {
      tradingIncomeSen: v('tradingIncome'), costOfSalesSen: v('costOfSales'), grossProfitSen, otherIncomeSen: v('otherIncome'), expensesSen: v('expenses'),
      betweenSen, profitBeforeTaxSen, taxationSen: v('taxation'), netProfitSen: profitBeforeTaxSen - v('taxation'),
    };
  }

  const estimated: Record<string, Estimated> = {};
  const total: Estimated = {};
  for (const col of input.columns) {
    const e = input.lines.get(col)?.estimated ?? {};
    if (Object.keys(e).length > 0) estimated[col] = e;
    for (const [key, byMonth] of Object.entries(e)) {
      const row = total[key] ?? (total[key] = {});
      for (const [m, sen] of Object.entries(byMonth)) row[m] = (row[m] ?? 0) + sen;
    }
  }
  if (Object.keys(total).length > 0) estimated[ALL_TOTAL] = total;
  return { blocks, between, totals, estimated };
}
