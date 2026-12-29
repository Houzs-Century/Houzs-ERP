import { FORECAST_BLOCKS, LINE_ID, blockOfSection, type ForecastAccount, type ForecastBlockKey, type ForecastTotals } from '../../vendor/shared/forecast-pnl';
import { pnlPlaces } from '../../vendor/shared/report-laying';
import type { LayoutItem } from '../../vendor/scm/lib/report-layout';
import type { RowPlace } from './reports/tableRows';

/** A line that is no account's (a supplier's rebate, estimated): the layout places it by its id, as an account by its code. */
export type ForecastFigure = { id: string; label: string; block: ForecastBlockKey };
/** `codes`: what a group or a block holds, its accounts by their code and its figures by their id; `home`: the block a line is
    of by its chart section, which the layout may have in another. */
export type ForecastRow =
  | { kind: 'category'; id: string; depth: number; label: string; codes: string[] }
  | { kind: 'account'; id: string; depth: number; account: ForecastAccount; home: ForecastBlockKey }
  | { kind: 'figure'; id: string; depth: number; label: string; home: ForecastBlockKey };
/** The group of what the layout does not place, as `layBlock` names it. */
export const UNASSIGNED = 'unassigned';
export type ForecastBlock = { key: ForecastBlockKey; title: string; rows: ForecastRow[]; codes: string[] };

/** The company P&L's blocks as it names them, each with the total it comes to. */
export const COMPANY_BLOCKS: Readonly<Record<ForecastBlockKey, { key: ForecastBlockKey; title: string; total: string; sum: keyof ForecastTotals }>> = {
  tradingIncome: { key: 'tradingIncome', title: 'Trading income', total: 'Total income', sum: 'tradingIncomeSen' },
  costOfSales: { key: 'costOfSales', title: 'Cost of sales', total: 'Total cost of sales', sum: 'costOfSalesSen' },
  otherIncome: { key: 'otherIncome', title: 'Other income', total: 'Total other income', sum: 'otherIncomeSen' },
  expenses: { key: 'expenses', title: 'Expenses', total: 'Total expenses', sum: 'expensesSen' },
  taxation: { key: 'taxation', title: 'Taxation', total: 'Total taxation', sum: 'taxationSen' },
};

type Line = { code: string; row: (depth: number) => ForecastRow };
/** The Forecast P&L's rows: a block's lines laid on the P&L's layout tree as the statement
    prints them, each category with what it holds; what the layout does not place goes under
    Unassigned, in the order given. The grid and its Performance view lay the same rows. */
function layBlock(items: readonly LayoutItem[], lines: readonly Line[], companyId: number | null): ForecastRow[] {
  const byCode = new Map(lines.map((l) => [l.code, l]));
  const placed = new Set<string>();
  const take = (code: string | undefined, depth: number): ForecastRow[] => {
    const line = code && !placed.has(code) ? byCode.get(code) : undefined;
    if (!line) return [];
    placed.add(line.code);
    return [line.row(depth)];
  };
  const codeOf = (r: ForecastRow): string[] => (r.kind === 'account' ? [r.account.code] : r.kind === 'figure' ? [r.id] : []);
  const walk = (list: readonly LayoutItem[], depth: number): ForecastRow[] => {
    const out: ForecastRow[] = [];
    for (const it of list) {
      if (it.kind === 'account') { out.push(...take(it.code, depth)); continue; }
      if (it.kind === 'subtotal') continue;
      if (companyId != null && it.hiddenFor?.includes(companyId)) continue;
      const kids: ForecastRow[] = [...take(it.code, depth + 1), ...walk(it.children, depth + 1)];
      if (kids.length === 0) continue;
      out.push({ kind: 'category', id: it.id, depth, label: it.label, codes: kids.flatMap(codeOf) }, ...kids);
    }
    return out;
  };
  const rows = walk(items, 1);
  const rest = [...byCode.keys()].filter((c) => !placed.has(c));
  if (rest.length > 0) rows.push({ kind: 'category', id: UNASSIGNED, depth: 1, label: 'Unassigned', codes: rest }, ...rest.flatMap((c) => take(c, 2)));
  return rows;
}

/** Each block of the P&L with the forecast's accounts, and a view's figures, laid on it, a line in the block the layout has it
    in: the grid's, its Performance view's and the side-by-side table's rows. */
export function forecastBlocks(
  accounts: readonly ForecastAccount[], figures: readonly ForecastFigure[], layout: Readonly<Record<string, LayoutItem[]>>, companyId: number | null,
): ForecastBlock[] {
  const places = pnlPlaces(layout, companyId);
  const lines: Array<Line & { at: ForecastBlockKey }> = [];
  for (const account of [...accounts].sort((a, b) => a.code.localeCompare(b.code))) {
    const { code } = account;
    const home = blockOfSection(account.section);
    if (home) lines.push({ code, at: places.get(code) ?? home, row: (depth) => ({ kind: 'account', id: LINE_ID.account(code), depth, account, home }) });
  }
  for (const { id, label, block: home } of figures) lines.push({ code: id, at: places.get(id) ?? home, row: (depth) => ({ kind: 'figure', id, depth, label, home }) });
  return FORECAST_BLOCKS.map((b) => {
    const here = lines.filter((l) => l.at === b.key);
    return { key: b.key, title: b.title, rows: layBlock(layout[b.key] ?? [], here, companyId), codes: here.map((l) => l.code) };
  });
}

/** What each line's row of the table prints, by the row's id, for its dragging. */
export const rowPlaces = (blocks: readonly ForecastBlock[]): ReadonlyMap<string, RowPlace> => new Map(blocks.flatMap((b) => b.rows.flatMap((r): Array<[string, RowPlace]> => {
  if (r.kind === 'category') return [];
  const home = r.home === b.key ? null : r.home;
  return [r.kind === 'account' ? [r.id, { code: r.account.code, home }] : [LINE_ID.figure(r.id), { code: r.id, home }]];
})));
