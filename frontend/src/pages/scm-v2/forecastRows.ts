import { FORECAST_BLOCKS, blockOfSection, type ForecastAccount, type ForecastBlockKey, type ForecastTotals } from '../../vendor/shared/forecast-pnl';
import type { LayoutItem } from '../../vendor/scm/lib/report-layout';

export type ForecastRow =
  | { kind: 'category'; id: string; depth: number; label: string; codes: string[] }
  | { kind: 'account'; id: string; depth: number; account: ForecastAccount };
export type ForecastBlock = { key: ForecastBlockKey; title: string; rows: ForecastRow[]; codes: string[] };

/** The company P&L's blocks as it names them, each with the total it comes to. */
export const COMPANY_BLOCKS: Readonly<Record<ForecastBlockKey, { key: ForecastBlockKey; title: string; total: string; sum: keyof ForecastTotals }>> = {
  tradingIncome: { key: 'tradingIncome', title: 'Trading income', total: 'Total income', sum: 'tradingIncomeSen' },
  costOfSales: { key: 'costOfSales', title: 'Cost of sales', total: 'Total cost of sales', sum: 'costOfSalesSen' },
  otherIncome: { key: 'otherIncome', title: 'Other income', total: 'Total other income', sum: 'otherIncomeSen' },
  expenses: { key: 'expenses', title: 'Expenses', total: 'Total expenses', sum: 'expensesSen' },
  taxation: { key: 'taxation', title: 'Taxation', total: 'Total taxation', sum: 'taxationSen' },
};

/** The Forecast P&L's rows: its accounts laid on the P&L's layout tree as the statement
    prints them, each category with its accounts; an account the layout does not place
    goes under Unassigned. The grid and its Performance view lay the same rows. */
export function layBlock(items: LayoutItem[], accounts: ForecastAccount[], companyId: number | null): { rows: ForecastRow[]; codes: string[] } {
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  const placed = new Set<string>();
  const take = (code: string | undefined, depth: number): ForecastRow[] => {
    const a = code ? byCode.get(code) : undefined;
    if (!a || placed.has(a.code)) return [];
    placed.add(a.code);
    return [{ kind: 'account', id: `acc:${a.code}`, depth, account: a }];
  };
  const walk = (list: LayoutItem[], depth: number): ForecastRow[] => {
    const out: ForecastRow[] = [];
    for (const it of list) {
      if (it.kind === 'account') { out.push(...take(it.code, depth)); continue; }
      if (it.kind === 'subtotal') continue;
      if (companyId != null && it.hiddenFor?.includes(companyId)) continue;
      const kids: ForecastRow[] = [...take(it.code, depth + 1), ...walk(it.children, depth + 1)];
      if (kids.length === 0) continue;
      const codes = kids.flatMap((r) => (r.kind === 'account' ? [r.account.code] : []));
      out.push({ kind: 'category', id: it.id, depth, label: it.label, codes }, ...kids);
    }
    return out;
  };
  const rows = walk(items, 1);
  const rest = accounts.filter((a) => !placed.has(a.code)).sort((a, b) => a.code.localeCompare(b.code));
  if (rest.length > 0) {
    rows.push({ kind: 'category', id: 'unassigned', depth: 1, label: 'Unassigned', codes: rest.map((a) => a.code) });
    for (const a of rest) rows.push({ kind: 'account', id: `acc:${a.code}`, depth: 2, account: a });
  }
  return { rows, codes: accounts.map((a) => a.code) };
}

/** Each block of the P&L with the forecast's accounts laid on it: the grid's, its Performance
    view's and the side-by-side table's rows. */
export const forecastBlocks = (accounts: ForecastAccount[], layout: Readonly<Record<string, LayoutItem[]>>, companyId: number | null): ForecastBlock[] =>
  FORECAST_BLOCKS.map((b) => {
    const laid = layBlock(layout[b.key] ?? [], accounts.filter((a) => blockOfSection(a.section) === b.key), companyId);
    return { key: b.key, title: b.title, rows: laid.rows, codes: laid.codes };
  });
