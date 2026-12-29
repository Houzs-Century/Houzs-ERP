// ----------------------------------------------------------------------------
// department-opex — operating and logistics in Performance, for a company with
// no Operation department of its own (owner 2026-12-29: 「PNL performance 的operating
// 和logistics应该不是用actual的吧，应该是用percentage的16%， above 400k 14%」).
//
// Such a company (2990) is billed for both by the company that runs them, a month
// behind and naming no showroom. On orders each place that sells takes a rate of
// its own sales excluding service of the month instead, in place of everything
// booked on the rate's account and the accounts it covers (transport is inside the
// rate, owner 2026-10-06). The month's rate goes by what the whole company sold:
// one rate up to an amount, a second for the whole month above it. Finance keeps
// both, and the accounts, on scm.acc_company_settings (acc/performance-pnl.ts).
//
// An account under a covered one that the chart gives to another department stays
// as booked: a fair's set up and dismantle transport is charged apart. A company
// with an Operation department charges by its own rates (department-charges.ts).
// Actual keeps every bill as booked. Pure.
// ----------------------------------------------------------------------------

import { accountsUnder, type PerformanceSettings } from '../../acc/performance-pnl';
import { fmtMoneySen } from '../shared/format';
import { atSecondRate, chargesOpex, opexRateBp, type OpexRate } from '../shared/opex-rate';
import type { MonthCharges } from './department-charges';
import { accountHome, type AccountHome, type DepartmentPlan, type DeptAccount } from './department-rows';

type ChartRow = Pick<DeptAccount, 'account_code' | 'parent_code' | 'logistics_row' | 'department_row'>;
const RUNNING: ReadonlySet<AccountHome['dept']> = new Set<AccountHome['dept']>(['operation', 'logistics', 'none']);

/** The accounts the rate covers beside its own: those Finance names with the accounts under them, less the ones the chart gives
    to a department other than Operation and Logistics. */
export function coveredBeside(s: Pick<PerformanceSettings, 'also'>, chart: readonly ChartRow[]): Set<string> {
  const byCode = new Map(chart.map((a) => [a.account_code, a] as const));
  return new Set([...accountsUnder(s.also, chart)].filter((code) => RUNNING.has(accountHome(byCode.get(code)).dept)));
}

/** The company's rule: Finance's rates and every account they stand in for. At 0% with no second rate the bills stand as booked. */
export type OpexRule = { settings: PerformanceSettings; codes: ReadonlySet<string> };
/** The rule of a company with no Operation department of its own; null for any other. */
export const opexRuleOf = (settings: PerformanceSettings, plan: DepartmentPlan, chart: readonly ChartRow[]): OpexRule | null =>
  (plan.departments.includes('operation') ? null : { settings, codes: new Set([settings.account, ...coveredBeside(settings, chart)]) });

/** The account the rate is on with its rates and the accounts it covers beside it; null while it charges nothing. */
export const opexTermsOf = ({ settings: { rateBp, above, account }, codes }: OpexRule): (OpexRate & { code: string; covers: string[] }) | null =>
  (chargesOpex({ rateBp, above }) ? { code: account, covers: [...codes].filter((code) => code !== account).sort(), rateBp, above } : null);

/** Each month's rate, in basis points, by what the whole company sold in it excluding service. */
export const opexRates = (r: OpexRate, base: ReadonlyMap<string, number>): Map<string, number> =>
  new Map([...base].map(([month, baseSen]) => [month, opexRateBp(r, baseSen)] as const));

/** The line in one column: the accounts it stands in for, which leave every column, and what the column pays by month, on the
    rate's own account. */
export type DeptOpex = { codes: ReadonlySet<string>; code: string; name: string; label: string; cells: Record<string, number> };

const pct = (bp: number): string => `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
const money = (sen: number): string => fmtMoneySen(sen).replace(/\.00$/, '');
const inThousands = (sen: number): string => (sen % 100_000 === 0 ? `${sen / 100_000}k` : money(sen));
const OPEX_NAME = 'Operating & logistics';
/** The line of a column that pays `paid`, month by month (none: one that sells nothing), its words the same in every column and
    month; null while the rule charges nothing. */
export const deptOpexOf = (rule: OpexRule, paid: ReadonlyArray<Pick<MonthCharges, 'month' | 'opex'>>): DeptOpex | null => {
  const terms = opexTermsOf(rule);
  return terms && {
    codes: rule.codes, code: terms.code, name: OPEX_NAME,
    label: `${OPEX_NAME} — ${pct(terms.rateBp)}${terms.above ? `, above ${inThousands(terms.above.sen)} ${pct(terms.above.bp)}` : ''}`,
    cells: Object.fromEntries(paid.map((m) => [m.month, m.opex] as const)),
  };
};

/** What stands behind one month's figure: its rate, the sales it is of and, at the second rate, why. `companySen`: what the whole
    company sold in the month. */
export const opexWorking = (r: OpexRate, baseSen: number, companySen: number): string =>
  `${pct(opexRateBp(r, companySen))} of sales excluding service, ${fmtMoneySen(baseSen)}`
  + (atSecondRate(r, companySen) ? ` (the company sold ${fmtMoneySen(companySen)} that month, above ${money(r.above!.sen)})` : '');
