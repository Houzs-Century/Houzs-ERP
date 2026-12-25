// A monthly cost nothing is recorded for yet, shown at last month's amount (owner
// 2026-12-02: 「如果没有amount的话可以自动拿上个月的amount吗？像hookka这样」, then
// 「要，11 月也补」; 2026-12-07 「要，照这样做」: payroll team by team, so an advance
// no longer switches off the other teams' pay). Commission, where the company releases it
// by sales, is the release still to post instead, a month with no commission bill yet at its
// orders' Event Commission amounts (2026-12-07 「只显示估算」); on orders, where the month's bills show in
// place of the release, such a month's bill is its orders' Event Commission amounts (2026-12-08
// 「commission还是空的」); the booth setup on orders is each fair's Setup in the month it starts,
// an estimate while the fair has no cost recorded (2026-12-16). The server adds the estimates
// to the P&L's figures and lists them (backend/src/acc/expense-estimates.ts,
// commission-estimate.ts); a screen only shades and explains.
import { fmtSenPlain } from '../../../../../shared/src/vendor/shared/format';
import { monthName, type StatementLine } from './statementColumns';

/** One account's estimate for one month, as GET /accounting/reports/pnl lists it. `partly`: the account
    has amounts recorded that month too, the estimate being its payroll teams with nothing recorded yet.
    `release`: the commission estimated by its release, with the months whose orders count at their
    Event Commission amounts; null on an estimate at last month's amount. */
export type PnlEstimate = { code: string; name: string; ym: string; sen: number; fromYm: string; partly: boolean; release: { standIn: string[] } | null };

/** The hover text of an account's figure holding estimates, else null (a category, a total, a booked figure). */
export function estimateText(estimates: readonly PnlEstimate[] | undefined, line: StatementLine): string | null {
  return line.kind === 'row' && line.code ? accountEstimateText(estimates, line.code) : null;
}
/** The hover text of account `code`'s figure holding estimates, else null. */
export function accountEstimateText(estimates: readonly PnlEstimate[] | undefined, code: string): string | null {
  const mine = (estimates ?? []).filter((e) => e.code === code);
  if (mine.length === 0) return null;
  const released = mine.filter((e) => e.release !== null);
  if (released.length > 0) return releaseText(released, released.flatMap((e) => e.release?.standIn ?? []));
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

const listOf = (months: readonly string[]): string => {
  const names = [...new Set(months)].sort().map(monthName);
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};
const standingIn = (standIn: readonly string[], through: string): string => {
  const counted = standIn.filter((m) => m <= through);
  return counted.length === 0 ? '' : `, orders of ${listOf(counted)} at their Event Commission amounts while no commission bill is keyed for them`;
};

/** The hover text of a commission figure estimated by its release, from its estimated part per month and
    the months standing in at their Event Commission amounts, else null. */
export function releaseText(parts: ReadonlyArray<{ ym: string; sen: number }>, standIn: readonly string[]): string | null {
  const shown = parts.filter((x) => x.sen !== 0);
  if (shown.length === 0) return null;
  const through = shown.map((x) => x.ym).sort().at(-1)!;
  const words = shown.map((x) => `${monthName(x.ym)}: ${fmtSenPlain(x.sen)}`);
  return `Includes an estimate, not posted: the monthly commission release still to post, worked out from sales so far${standingIn(standIn, through)} (${words.join('; ')}).`;
}

/** The hover text of a commission figure on orders holding a month no commission bill is keyed for yet, its
    orders' Event Commission amounts standing in for the bill, else null. */
export function standInText(parts: ReadonlyArray<{ ym: string; sen: number }>): string | null {
  const shown = parts.filter((x) => x.sen !== 0);
  if (shown.length === 0) return null;
  const words = shown.map((x) => `${monthName(x.ym)}: ${fmtSenPlain(x.sen)}`);
  return `Includes an estimate, not posted: no commission bill is keyed for ${listOf(shown.map((x) => x.ym))} yet, so the orders' Event Commission amounts stand in (${words.join('; ')}).`;
}

/** The hover text of the booth setup on orders holding a fair with no cost recorded yet, else null. */
export function boothText(parts: ReadonlyArray<{ ym: string; sen: number }>): string | null {
  const shown = parts.filter((x) => x.sen !== 0);
  if (shown.length === 0) return null;
  const words = shown.map((x) => `${monthName(x.ym)}: ${fmtSenPlain(x.sen)}`);
  return `Includes an estimate, not posted: a fair with no setup cost recorded yet counts at its typed Forecast, else at the last same fair's amount (${words.join('; ')}).`;
}

type PartsText = (parts: ReadonlyArray<{ ym: string; sen: number }>) => string | null;
type PartOf = (column: string) => Readonly<Record<string, number>>;
function cellsBy(columns: readonly string[], partOf: PartOf, textOf: PartsText): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const c of columns) {
    const text = textOf(Object.entries(partOf(c)).map(([ym, sen]) => ({ ym, sen })));
    if (text) out[c] = text;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** A Department P&L figure's hover text per column. `standIn`: on the commission estimated by its
    release, the months standing in, else null. */
export function estimateCells(columns: readonly string[], partOf: PartOf, standIn: readonly string[] | null): Record<string, string> | undefined {
  return cellsBy(columns, partOf, (parts) => (standIn ? releaseText(parts, standIn) : deptEstimateText(parts)));
}

/** The commission figure on orders' hover text per column, its stand-in bills (standInText). */
export function standInCells(columns: readonly string[], partOf: PartOf): Record<string, string> | undefined {
  return cellsBy(columns, partOf, standInText);
}

/** The booth setup on orders' hover text per column (boothText). */
export function boothCells(columns: readonly string[], partOf: PartOf): Record<string, string> | undefined {
  return cellsBy(columns, partOf, boothText);
}

/** What an estimate's line behind a figure says. */
export const estimateLineText = (ym: string): string =>
  `Estimate, not posted: nothing recorded for ${monthName(ym)} yet, so ${monthName(monthBefore(ym))}'s figure stands`;

/** What the commission release's estimate line behind a figure says. */
export const releaseLineText = (ym: string, standIn: readonly string[]): string =>
  `Estimate, not posted: ${monthName(ym)}'s commission release still to post, worked out from sales${standingIn(standIn, ym)}`;

/** The line an exported sheet carries when it shows estimates. */
export const ESTIMATE_META = { label: 'Estimates', value: 'Includes monthly costs not recorded yet, at last month\'s amount, and commission still to be released, worked out from sales (not posted)' };

/** The same, where the booth setup counts each fair at Project Overview's Setup. */
export const BOOTH_ESTIMATE_META = {
  label: ESTIMATE_META.label,
  value: `${ESTIMATE_META.value}; the booth setup of a fair with no cost recorded yet at its typed Forecast, else at the last same fair's amount`,
};

/** The note under a statement that shows estimates. */
export const ESTIMATE_NOTE = 'Shaded figures are estimates: a monthly cost with nothing recorded yet in last month or this month shows at the month before\'s amount (hover for which); commission released by sales shows the release still to post, a month with no commission bill yet at its orders\' Event Commission amounts. Nothing is posted; anything recorded replaces it. Payroll goes team by team: an advance or one team\'s pay leaves the other teams estimated.';
