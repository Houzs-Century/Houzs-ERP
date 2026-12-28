import { FORECAST_BLOCKS, blockOfSection, type ForecastAccount, type ForecastBlockKey, type ForecastTotals } from '../../vendor/shared/forecast-pnl';
import type { LayoutItem } from '../../vendor/scm/lib/report-layout';

/** A line that is no account's (a supplier's rebate, estimated): the layout places it by its id, as an account by its code. */
export type ForecastFigure = { id: string; label: string; block: ForecastBlockKey };
/** `codes`: what a group or a block holds, its accounts by their code and its figures by their id. */
export type ForecastRow =
  | { kind: 'category'; id: string; depth: number; label: string; codes: string[] }
  | { kind: 'account'; id: string; depth: number; account: ForecastAccount }
  | { kind: 'figure'; id: string; depth: number; label: string };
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

/** The Forecast P&L's rows: its accounts and figures laid on the P&L's layout tree as the statement
    prints them, each category with what it holds; what the layout does not place goes under
    Unassigned. The grid and its Performance view lay the same rows. */
export function layBlock(
  items: LayoutItem[], accounts: readonly ForecastAccount[], figures: readonly ForecastFigure[], companyId: number | null,
): { rows: ForecastRow[]; codes: string[] } {
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  const byId = new Map(figures.map((x) => [x.id, x]));
  const placed = new Set<string>();
  const take = (code: string | undefined, depth: number): ForecastRow[] => {
    if (!code || placed.has(code)) return [];
    const account = byCode.get(code);
    const figure = byId.get(code);
    if (!account && !figure) return [];
    placed.add(code);
    return [account ? { kind: 'account', id: `acc:${code}`, depth, account } : { kind: 'figure', id: code, depth, label: figure!.label }];
  };
  const codeOf = (r: ForecastRow): string[] => (r.kind === 'account' ? [r.account.code] : r.kind === 'figure' ? [r.id] : []);
  const walk = (list: LayoutItem[], depth: number): ForecastRow[] => {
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
  const codes = [...[...byCode.keys()].sort((a, b) => a.localeCompare(b)), ...byId.keys()];
  const rest = codes.filter((c) => !placed.has(c));
  if (rest.length > 0) rows.push({ kind: 'category', id: UNASSIGNED, depth: 1, label: 'Unassigned', codes: rest }, ...rest.flatMap((c) => take(c, 2)));
  return { rows, codes };
}

/** Each block of the P&L with the forecast's accounts, and a view's figures, laid on it: the grid's, its Performance
    view's and the side-by-side table's rows. */
export const forecastBlocks = (
  accounts: readonly ForecastAccount[], figures: readonly ForecastFigure[], layout: Readonly<Record<string, LayoutItem[]>>, companyId: number | null,
): ForecastBlock[] =>
  FORECAST_BLOCKS.map((b) => {
    const laid = layBlock(layout[b.key] ?? [], accounts.filter((a) => blockOfSection(a.section) === b.key), figures.filter((x) => x.block === b.key), companyId);
    return { key: b.key, title: b.title, rows: laid.rows, codes: laid.codes };
  });
