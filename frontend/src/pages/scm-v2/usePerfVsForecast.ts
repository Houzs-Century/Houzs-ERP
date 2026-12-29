// ----------------------------------------------------------------------------
// usePerfVsForecast — the reads behind Performance beside the Forecast's Performance
// (owner 2026-12-04, perfVsForecastLines.ts lays them out): the Forecast P&L (its grid,
// accounts and rows; it says whether the company sells at fairs or in its showrooms),
// then — only for a company that does — the fairs over the periods' months where the
// view is on them, the 3-month averages of the lines not keyed (owner 2026-12-11), what
// Finance typed over the view (owner 2026-12-15) and All departments on orders for each
// period, side by side.
// ----------------------------------------------------------------------------

import { useMemo } from 'react';
import { getActiveCompanyId } from '../../lib/activeCompany';
import { todayMyt } from '../../vendor/scm/lib/dates';
import { useDepartmentsAllFor } from '../../vendor/scm/lib/department-queries';
import { useForecast, useForecastDepartments, useForecastFairsOver, useForecastTyped } from '../../vendor/scm/lib/forecast-queries';
import type { MonthlyLine } from '../../vendor/scm/lib/report-monthly';
import { NO_PURCHASES, standInCodes } from '../../vendor/shared/forecast-pnl';
import { draftOf } from './forecastDraft';
import { figureLines, performanceOn, type PerformanceOn } from './forecastPerformanceView';
import { printingOf, profileOf } from './forecastPrinted';
import { forecastBlocks } from './forecastRows';
import { forecastSideOf, monthsIn, perfVsForecastLines, type PerfForecastRead } from './perfVsForecastLines';
import { allDepartmentsOn, type Later } from './reports/laidAgain';

/** `on`: what the Forecast's Performance view is made on, null for a company with no such view, undefined until that is
 *  read; `reads` each period's two sides, null until every read is in. */
export type PerfVsForecast = {
  on: PerformanceOn | null | undefined;
  reads: PerfForecastRead[] | null;
  lines: MonthlyLine[];
  error: unknown;
};

/** The periods' reads (each `from`/`to` whole months), only while `enabled`; the rows are on the forecast's layout, or on the one
 *  `later` than it that the page's rows have been dragged to. */
export function usePerfVsForecast(periods: ReadonlyArray<{ key: string | null; from: string; to: string }>, enabled: boolean, later: Later): PerfVsForecast {
  const fc = useForecast(enabled);
  const sells = fc.data ? performanceOn(fc.data) : undefined;
  const reading = enabled && sells != null;
  const from = periods.reduce((m, p) => (p.from < m ? p.from : m), periods[0]?.from ?? '');
  const to = periods.reduce((m, p) => (p.to > m ? p.to : m), periods[0]?.to ?? '');
  const atFairs = sells === 'fairs';
  const fairs = useForecastFairsOver(from.slice(0, 7), to.slice(0, 7), reading && atFairs);
  const depts = useForecastDepartments(reading);
  const typed = useForecastTyped(reading);
  const on = depts.data && !depts.data.departments ? null : sells;
  const all = useDepartmentsAllFor('performance', periods, reading && on !== null);
  const companyId = getActiveCompanyId();
  const today = todayMyt();
  const standIns = useMemo(() => fairs.data?.standIns ?? {}, [fairs.data]);

  const reads = useMemo<PerfForecastRead[] | null>(() => {
    const f = fc.data;
    const d = depts.data?.departments;
    if (!reading || !f || (atFairs && !fairs.data) || !all.complete || !d || !typed.data) return null;
    const { months: typedOver } = typed.data;
    const replaced = standInCodes(standIns);
    const actual = draftOf(f);
    return periods.map((p, i) => ({
      period: p.key,
      perf: all.data[i]!,
      forecast: forecastSideOf(monthsIn(p.from, p.to), actual, f.accounts, f.purchases ?? NO_PURCHASES, fairs.data?.months ?? [], replaced, d, typedOver, today),
    }));
  }, [reading, atFairs, fc.data, fairs.data, standIns, depts.data, typed.data, all.complete, all.data, periods, today]);
  const lines = useMemo(() => {
    const d = depts.data?.departments;
    if (!reads || !fc.data || !d) return [];
    const { layout } = later(fc.data.layout.asOf) ?? fc.data;
    const blocks = forecastBlocks(fc.data.accounts, figureLines(d), layout.blocks, companyId);
    const laid = reads.map((r) => ({ ...r, perf: allDepartmentsOn(r.perf, later(r.perf.layoutAsOf)) }));
    return perfVsForecastLines(laid, blocks, standIns, d.places, printingOf(blocks, d.places ? null : { standIns, profile: profileOf(fc.data) }));
  }, [reads, fc.data, standIns, depts.data, companyId, later]);

  return { on, reads, lines, error: fc.error ?? fairs.error ?? depts.error ?? typed.error ?? all.error ?? null };
}
