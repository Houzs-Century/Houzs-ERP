// ----------------------------------------------------------------------------
// useForecastCompare — what the Forecast P&L's Actual reads to set Actual beside the
// forecast (owner 2026-12-22, forecastCompare.ts): each month's forecast as kept, what is
// typed on it since in it (owner 2026-12-23), and the orders each month took, the P&L
// month by month (on a department, its page on the Department P&L), what each supplier
// billed; read only while it shows, By month. On unless the address says `fbeside=0`.
// ----------------------------------------------------------------------------

import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useDepartmentView } from '../../vendor/scm/lib/department-queries';
import { useActualPnlMonths, useForecastBought, useForecastKept } from '../../vendor/scm/lib/forecast-queries';
import type { AutoRevenueMonth } from '../../vendor/shared/forecast-auto';
import { anyTyped, pastMonth, type PastAt } from '../../vendor/shared/forecast-past';
import { NO_DEPARTMENT, type DepartmentMonth } from '../../vendor/shared/forecast-pnl';
import { datesOf } from './departmentPnlParts';
import {
  BESIDE, actualKey, columnOf, companyActual, departmentActual, differenceKey, differenceView, keptTitle, pastMonths, DIFFERENCE_TITLE,
  type ActualMonth, type PastMonth,
} from './forecastCompare';
import { figuresAt, type TypedFigures } from './forecastDraft';
import { ALL_DEPARTMENTS, viewOf, type MonthView } from './forecastPerformanceView';

const NONE_TYPED: ReturnType<typeof figuresAt> = { lines: {}, suppliers: {}, departments: {} };
/** A month gone by's forecast: as it counts, with what is typed on it since, and as kept; null where there is none. */
export type PastForecastMonth = { now: DepartmentMonth | null; kept: DepartmentMonth | null };
const errText = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'could not be read');

/** Actual beside the forecast: `offered` By month on All departments or a department (each has its page on the Department
    P&L; amounts on no department yet have none),
    `shows` while it is on there too. `past`: the months gone by shown, `forecasts` the forecast of each, `views`
    every column's month that is not the forecast's own (Actual, the difference, a month gone by's forecast), `says` what a
    figure there says on hover, `others` what the books hold on no line of the forecast, `teams` G&A's HQ teams' pay,
    `newOrders` the orders a month took, `revenue` how a month gone by's sales were worked out.
    Given: `ran`, the months typed while they ran, `live` their forecast as typed, which stands where none was kept; `since`,
    what is typed on the months gone by; `split`, what a month gone by is counted with (vendor/shared/forecast-past.ts). */
export function useForecastCompare(at: {
  current: string; today: string; from: string; to: string; byMonth: boolean; ahead: readonly string[]; ran: ReadonlySet<string>; since: TypedFigures;
  dept: string; split: PastAt; live: Readonly<Record<string, MonthView | undefined>>;
}) {
  const [params, setParams] = useSearchParams();
  const on = params.get(BESIDE) !== '0';
  const setOn = (yes: boolean) => setParams((cur) => {
    const next = new URLSearchParams(cur);
    if (yes) next.delete(BESIDE); else next.set(BESIDE, '0');
    return next;
  }, { replace: true });
  const offered = at.byMonth && at.dept !== NO_DEPARTMENT;
  const shows = on && offered;
  const gone = useMemo(() => (shows ? pastMonths(at.current, at.from, at.to) : []), [shows, at.current, at.from, at.to]);
  const withCurrent = shows && at.ahead.includes(at.current);
  const read = useMemo(() => [...gone, ...(withCurrent ? [at.current] : [])], [gone, withCurrent, at.current]);
  const first = read[0] ?? at.current;
  const last = read.at(-1) ?? at.current;
  const enabled = read.length > 0;
  const kept = useForecastKept(first, last, enabled);
  const bought = useForecastBought(first, last, enabled);
  const pnl = useActualPnlMonths(read, enabled);
  const onDept = shows && at.dept !== ALL_DEPARTMENTS;
  const span = datesOf([first, last]);
  const deptRead = useDepartmentView(at.dept, 'actual', span.from, span.to, enabled && onDept);

  const { accounts } = at.split;
  const past = useMemo<PastMonth[]>(() => (kept.data ? gone.map((m) => {
    const k = kept.data.months.find((x) => x.month === m);
    return { month: m, kept: k ? { keptOn: k.keptOn, rebuilt: k.rebuilt } : null, typed: anyTyped(figuresAt(at.since, m)) || (!k && at.ran.has(m)) };
  }) : []), [kept.data, gone, at.since, at.ran]);
  const asKept = useMemo(() => new Map((kept.data?.months ?? []).map((k) => [k.month, pastMonth(k.figures, NONE_TYPED, at.split)] as const)), [kept.data, at.split]);
  const forecasts = useMemo(() => new Map(past.map(({ month: m }): [string, PastForecastMonth] => {
    const was = asKept.get(m) ?? null;
    const since = figuresAt(at.since, m);
    return [m, { kept: was, now: anyTyped(since) ? pastMonth(was, since, at.split) : was }];
  })), [past, asKept, at.since, at.split]);

  const company = useMemo(() => Object.fromEntries(read.flatMap((m) => {
    const p = pnl.data[m];
    return p ? [[m, companyActual(m, p, accounts, bought.data ?? null)] as const] : [];
  })) as Readonly<Partial<Record<string, ActualMonth>>>, [read, pnl.data, accounts, bought.data]);
  const actual = useMemo<Readonly<Partial<Record<string, ActualMonth>>>>(() => {
    if (at.dept === ALL_DEPARTMENTS) return company;
    if (!onDept || !deptRead.data) return {};
    return departmentActual(deptRead.data, read.filter((m) => company[m]), accounts, (m) => company[m]);
  }, [at.dept, onDept, deptRead.data, read, company, accounts]);

  const views = useMemo(() => {
    const out: Record<string, MonthView> = {};
    for (const p of past) {
      const now = forecasts.get(p.month)?.now;
      const forecast = now ? viewOf(now, at.dept) : p.typed ? at.live[p.month] : undefined;
      if (forecast) out[p.month] = forecast;
    }
    for (const m of read) {
      const a = actual[m]?.view;
      if (!a) continue;
      out[actualKey(m)] = a;
      const f = m in out ? out[m] : at.live[m];
      if (f && (m === at.current || past.some((p) => p.month === m && (p.kept || p.typed)))) out[differenceKey(m)] = differenceView(a, f);
    }
    return out;
  }, [past, forecasts, at.dept, at.live, read, actual, at.current]);

  const revenue = useMemo(() => new Map<string, AutoRevenueMonth>(past.flatMap((p) => {
    const r = kept.data?.months.find((x) => x.month === p.month)?.revenue;
    return r ? [[p.month, r] as const] : [];
  })), [past, kept.data]);

  const says = (key: string, code: string): string | null => {
    const { kind, month } = columnOf(key);
    if (kind === 'difference') return DIFFERENCE_TITLE;
    if (kind === 'actual') return actual[month]?.says[code] ?? null;
    const p = past.find((x) => x.month === month);
    return p ? keptTitle(p) : null;
  };
  const problem = [kept.isError ? `the forecasts kept: ${errText(kept.error)}` : '', bought.isError ? `what was bought: ${errText(bought.error)}` : '',
    pnl.error ? `the P&L: ${errText(pnl.error)}` : '', deptRead.isError ? `the Department P&L: ${errText(deptRead.error)}` : ''].filter(Boolean);
  return {
    on, setOn, offered, shows, past, forecasts, views, says, revenue,
    current: withCurrent ? at.current : null,
    others: (key: string) => (columnOf(key).kind === 'actual' ? actual[columnOf(key).month]?.others ?? {} : {}),
    teams: (key: string): Readonly<Record<string, number>> | null => {
      const { kind, month } = columnOf(key);
      return kind === 'actual' ? actual[month]?.teams ?? {} : null;
    },
    newOrders: (month: string): number | null => kept.data?.newOrders[month] ?? (kept.data ? 0 : null),
    waiting: enabled && (kept.isPending || bought.isPending || pnl.waiting || (onDept && deptRead.isPending)),
    problem: problem.length > 0 ? `Actual could not be set beside the forecast: ${problem.join('; ')}.` : null,
  };
}
export type ForecastCompare = ReturnType<typeof useForecastCompare>;
