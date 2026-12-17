// ----------------------------------------------------------------------------
// department-booth-setup — the booth set up in Performance, for a company that
// sells at fairs (owner 2026-12-15: 「Performance PNL 的booth set up 可能要拿
// project overview的」; 2026-12-16: 「做第 1 点」).
//
// The set up bills of a fair are often booked the month after it, so by the day
// booked one month carries another's fairs. On orders the figure is Project
// Overview's Setup of each fair, in the month the fair starts: its own figure,
// else its typed Forecast, else the last same fair's (services/fairForecastMonths.ts
// boothSetups). The set up accounts are the expense accounts the chart puts on
// the event page's Setup row (scm.accounts.pms_row); a company with none keeps
// its booth set up as booked. The figure sits on the first of them, in the
// department that sells, in place of
//   · the lines booked on those accounts for the fairs it is kept for, whatever
//     month and department they are booked in;
//   · last month's amount, where nothing was recorded yet.
// A line naming no such fair (none, a cancelled one, one before the orders became
// the record) stays in the month booked. Actual keeps every bill as booked. Pure.
// ----------------------------------------------------------------------------

import type { BoothSetup, BoothSetups } from '../../services/fairForecastMonths';
import { fmtMoneySen } from '../shared/format';

/** The company's set up accounts in code order (one at least), and its fairs' Setup. */
export type BoothSetupRead = BoothSetups & { accounts: readonly string[] };

/** The figure on the selling department: per month, the part of it that is an estimate, and what the lines it stands in for had booked. */
export type DeptBoothSetup = { code: string; name: string; cells: Record<string, number>; estimated: Record<string, number>; bookedSen: number };

const add = (into: Record<string, number>, month: string, sen: number): void => { into[month] = (into[month] ?? 0) + sen; };

export function deptBoothSetup(fairs: readonly BoothSetup[], account: { code: string; name: string }, bookedSen: number): DeptBoothSetup {
  const out: DeptBoothSetup = { ...account, cells: {}, estimated: {}, bookedSen };
  for (const f of fairs) {
    add(out.cells, f.month, f.sen);
    if (f.source !== 'actual') add(out.estimated, f.month, f.sen);
  }
  return out;
}

export const boothSetupLabel = (b: Pick<DeptBoothSetup, 'code' | 'name' | 'bookedSen'>): string =>
  `${b.code} · ${b.name} — Project Overview's Setup, each fair in the month it starts (${fmtMoneySen(b.bookedSen)} booked)`;

/** What stands behind a fair's figure, as its line is marked. */
export const FAIR_SOURCE = { actual: 'fair', forecast: 'fair_forecast', last_event: 'fair_last_event' } as const satisfies Record<BoothSetup['source'], string>;
