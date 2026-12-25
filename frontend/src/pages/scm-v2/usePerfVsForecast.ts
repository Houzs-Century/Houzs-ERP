// ----------------------------------------------------------------------------
// usePerfVsForecast — the reads behind Performance beside the Forecast's Performance
// (owner 2026-12-04, perfVsForecastLines.ts lays them out): the Forecast P&L (its grid,
// accounts and rows; it says whether the company sells at fairs), then — only for a
// company that does — the fairs over the periods' months, the 3-month averages of the
// lines not keyed (owner 2026-12-11), what Finance typed over the view (owner 2026-12-15)
// and All departments on orders for each period, side by side.
// ----------------------------------------------------------------------------

import { useMemo } from 'react';
import { getActiveCompanyId } from '../../lib/activeCompany';
import { useDepartmentsAllFor } from '../../vendor/scm/lib/department-queries';
import { useForecast, useForecastDepartments, useForecastFairsOver, useForecastTyped } from '../../vendor/scm/lib/forecast-queries';
import type { MonthlyLine } from '../../vendor/scm/lib/report-monthly';
import { NO_PURCHASES, standInCodes } from '../../vendor/shared/forecast-pnl';
import { forecastBlocks } from './forecastRows';
import { forecastSideOf, monthsIn, perfVsForecastLines, type PerfForecastRead } from './perfVsForecastLines';

/** `sellsAtFairs` null until the Forecast P&L is read; `reads` each period's two sides, null until every read is in. */
export type PerfVsForecast = {
  sellsAtFairs: boolean | null;
  reads: PerfForecastRead[] | null;
  lines: MonthlyLine[];
  error: unknown;
};

/** The periods' reads (each `from`/`to` whole months), only while `enabled`. */
export function usePerfVsForecast(periods: ReadonlyArray<{ key: string | null; from: string; to: string }>, enabled: boolean): PerfVsForecast {
  const fc = useForecast(enabled);
  const sellsAtFairs = fc.data ? fc.data.sellsAtFairs === true : null;
  const on = enabled && sellsAtFairs === true;
  const from = periods.reduce((m, p) => (p.from < m ? p.from : m), periods[0]?.from ?? '');
  const to = periods.reduce((m, p) => (p.to > m ? p.to : m), periods[0]?.to ?? '');
  const fairs = useForecastFairsOver(from.slice(0, 7), to.slice(0, 7), on);
  const depts = useForecastDepartments(on);
  const typed = useForecastTyped(on);
  const all = useDepartmentsAllFor('performance', periods, on);
  const companyId = getActiveCompanyId();

  const reads = useMemo<PerfForecastRead[] | null>(() => {
    const f = fc.data;
    const fair = fairs.data;
    const d = depts.data?.departments;
    if (!on || !f || !fair || !all.complete || !d || !typed.data) return null;
    const { months: typedOver } = typed.data;
    const replaced = standInCodes(fair.standIns);
    return periods.map((p, i) => ({
      period: p.key,
      perf: all.data[i]!,
      forecast: forecastSideOf(monthsIn(p.from, p.to), f.months, f.suppliers ?? {}, f.departments ?? {}, f.accounts, f.purchases ?? NO_PURCHASES, fair.months, replaced, d, typedOver),
    }));
  }, [on, fc.data, fairs.data, depts.data, typed.data, all.complete, all.data, periods]);
  const lines = useMemo(() => {
    if (!reads || !fc.data || !fairs.data) return [];
    return perfVsForecastLines(reads, forecastBlocks(fc.data.accounts, fc.data.layout.blocks, companyId), fairs.data.standIns);
  }, [reads, fc.data, fairs.data, companyId]);

  return { sellsAtFairs, reads, lines, error: fc.error ?? fairs.error ?? depts.error ?? typed.error ?? all.error ?? null };
}
