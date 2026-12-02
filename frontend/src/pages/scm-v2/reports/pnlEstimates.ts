// A monthly cost nothing is recorded for yet, shown at last month's amount (owner
// 2026-12-02: 「如果没有amount的话可以自动拿上个月的amount吗？像hookka这样」, then
// 「要，11 月也补」). The server adds the estimates to the P&L's figures and lists
// them (backend/src/acc/expense-estimates.ts); a screen only shades and explains.
import { fmtSenPlain } from '../../../../../shared/src/vendor/shared/format';
import { monthName, type StatementLine } from './statementColumns';

/** One account's estimate for one month, as GET /accounting/reports/pnl lists it. */
export type PnlEstimate = { code: string; name: string; ym: string; sen: number; fromYm: string };

/** The hover text of an account's figure holding estimates, else null (a category, a total, a booked figure). */
export function estimateText(estimates: readonly PnlEstimate[] | undefined, line: StatementLine): string | null {
  if (line.kind !== 'row' || !line.code) return null;
  const mine = (estimates ?? []).filter((e) => e.code === line.code);
  if (mine.length === 0) return null;
  const parts = mine.map((e) => `${monthName(e.ym)}: ${fmtSenPlain(e.sen)}, ${monthName(e.fromYm)}'s amount`);
  return `Estimate, not posted. Nothing recorded yet, so last month's amount is shown (${parts.join('; ')}).`;
}

/** The note under a statement that shows estimates. */
export const ESTIMATE_NOTE = 'Shaded figures are estimates: a monthly cost with nothing recorded yet in last month or this month shows at the month before\'s amount (hover for which). Nothing is posted; anything recorded replaces it.';
