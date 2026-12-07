// A monthly cost nothing is recorded for yet, shown at last month's amount (owner
// 2026-12-02: 「如果没有amount的话可以自动拿上个月的amount吗？像hookka这样」, then
// 「要，11 月也补」; 2026-12-07 「要，照这样做」: payroll team by team, so an advance
// no longer switches off the other teams' pay). The server adds the estimates to the
// P&L's figures and lists them (backend/src/acc/expense-estimates.ts); a screen only
// shades and explains.
import { fmtSenPlain } from '../../../../../shared/src/vendor/shared/format';
import { monthName, type StatementLine } from './statementColumns';

/** One account's estimate for one month, as GET /accounting/reports/pnl lists it. `partly`: the account
    has amounts recorded that month too, the estimate being its payroll teams with nothing recorded yet. */
export type PnlEstimate = { code: string; name: string; ym: string; sen: number; fromYm: string; partly: boolean };

/** The hover text of an account's figure holding estimates, else null (a category, a total, a booked figure). */
export function estimateText(estimates: readonly PnlEstimate[] | undefined, line: StatementLine): string | null {
  if (line.kind !== 'row' || !line.code) return null;
  const mine = (estimates ?? []).filter((e) => e.code === line.code);
  if (mine.length === 0) return null;
  const parts = mine.map((e) => `${monthName(e.ym)}: ${fmtSenPlain(e.sen)}, ${monthName(e.fromYm)}'s amount`);
  if (mine.some((e) => e.partly)) return `Includes an estimate, not posted: the payroll teams with nothing recorded yet show last month's amount (${parts.join('; ')}).`;
  return `Estimate, not posted. Nothing recorded yet, so last month's amount is shown (${parts.join('; ')}).`;
}

const monthBefore = (ym: string): string => {
  const [y, m] = ym.slice(0, 7).split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

/** The hover text of a Department P&L figure holding estimates, from its estimated part per month, else null. */
export function deptEstimateText(parts: ReadonlyArray<{ ym: string; sen: number }>): string | null {
  const shown = parts.filter((x) => x.sen !== 0);
  if (shown.length === 0) return null;
  const words = shown.map((x) => `${monthName(x.ym)}: ${fmtSenPlain(x.sen)}, ${monthName(monthBefore(x.ym))}'s amount`);
  return `Includes an estimate, not posted. Nothing recorded yet, so last month's amount is shown (${words.join('; ')}).`;
}

/** A Department P&L figure's hover text per column: each column's own months (the Total's, every month). */
export function estimateCells(byMonth: Readonly<Record<string, number>> | undefined, columns: readonly string[], monthsOf: (column: string) => readonly string[]): Record<string, string> | undefined {
  if (!byMonth) return undefined;
  const out: Record<string, string> = {};
  for (const c of columns) {
    const text = deptEstimateText(monthsOf(c).map((ym) => ({ ym, sen: byMonth[ym] ?? 0 })));
    if (text) out[c] = text;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** What an estimate's line behind a figure says. */
export const estimateLineText = (ym: string): string =>
  `Estimate, not posted: nothing recorded for ${monthName(ym)} yet, so ${monthName(monthBefore(ym))}'s figure stands`;

/** The line an exported sheet carries when it shows estimates. */
export const ESTIMATE_META = { label: 'Estimates', value: 'Includes monthly costs not recorded yet, at last month\'s amount (not posted)' };

/** The note under a statement that shows estimates. */
export const ESTIMATE_NOTE = 'Shaded figures are estimates: a monthly cost with nothing recorded yet in last month or this month shows at the month before\'s amount (hover for which). Nothing is posted; anything recorded replaces it. Payroll goes team by team: an advance or one team\'s pay leaves the other teams estimated.';
