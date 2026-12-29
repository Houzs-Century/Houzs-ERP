
import { useMemo, useRef } from 'react';
import { fmtDate, fmtSenPlain } from '../../../../../shared/src/vendor/shared/format';
import { useDashboardChart, type ChartSeries, type DashboardChartPeriod } from '../../../vendor/scm/lib/dashboard-queries';
import { monthEnd, monthStart } from '../../../lib/dateRangePresets';
import { DashboardChart } from '../DashboardChart';
import { nextChartWindow, windowMonths, type ChartWindow } from './chartWindow';
import { useReportRange } from './useReportRange';
import s from './ReportChart.module.css';

/** The report charts' one palette (owner 2026-11-02: petrol, gold, warm grey). */
export const REPORT_CHART_COLORS = { petrol: '#16695f', gold: '#d8a85a', grey: '#a3a99b' } as const;

export type ChartBarSeries = { key: string; label: string; color: string };
/** One month as the chart draws it: its bars, and the bottom line under them and in its card. */
export type ChartMonth = {
  month: string;
  values: Record<string, number | null>;
  bottom: Array<{ label: string; value: string; loss?: boolean }>;
  under: { text: string; loss: boolean } | null;
};

/** RM thousand, a loss in brackets: 41, (12), 0.4. */
export const thousands = (sen: number): string => {
  const k = Math.abs(sen) / 100_000;
  const text = k >= 10 ? Math.round(k).toLocaleString('en-MY') : k.toFixed(1);
  return sen < 0 ? `(${text})` : text;
};

const monthLong = (m: string): string =>
  new Date(`${m}T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthAxis = (m: string): string =>
  new Date(`${m}T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });

/** The months a chart shows for the range in use — kept while the range sits inside them. */
export function useChartMonths(from: string, to: string, usable: boolean): ChartWindow | null {
  const last = useRef<ChartWindow | null>(null);
  return useMemo(() => {
    if (!usable) return last.current;
    last.current = nextChartWindow(last.current, from, to);
    return last.current;
  }, [from, to, usable]);
}

/** One series of the dashboard's months for a window — one read, the statements' own builders. */
export function useChartPeriods(win: ChartWindow, series: ChartSeries) {
  const q = useDashboardChart({ series, from: win.from.slice(0, 7), to: win.to.slice(0, 7) });
  const byMonth = useMemo(() => new Map((q.data?.periods ?? []).map((p): [string, DashboardChartPeriod] => [`${p.key}-01`, p])), [q.data]);
  return { byMonth, isLoading: q.isLoading, isError: q.isError, today: q.data?.today };
}

/** The P&L's bars by month: the Finance reports' and the forecast's. */
export const PNL_SERIES: ChartBarSeries[] = [
  { key: 'revenue', label: 'Revenue', color: REPORT_CHART_COLORS.petrol },
  { key: 'cost', label: 'Cost of sales', color: REPORT_CHART_COLORS.gold },
  { key: 'opex', label: 'Operating expenses', color: REPORT_CHART_COLORS.grey },
];
/** A month of the P&L's bars; the margin worked here, once, of the sales every % is of (`baseSen`). */
export function pnlBars(a: { salesSen: number; costOfSalesSen: number; expensesSen: number; netProfitSen: number }, baseSen: number): Omit<ChartMonth, 'month'> {
  const loss = a.netProfitSen < 0;
  return {
    values: { revenue: a.salesSen, cost: a.costOfSalesSen, opex: a.expensesSen },
    bottom: [
      { label: 'Net profit', value: fmtSenPlain(a.netProfitSen), loss },
      { label: 'Net margin', value: baseSen ? `${((a.netProfitSen / baseSen) * 100).toFixed(1)}%` : '—', loss },
    ],
    under: { text: thousands(a.netProfitSen), loss },
  };
}

type BarsProps = {
  title: string;
  series: ChartBarSeries[];
  months: ChartMonth[];
  loading: boolean;
  failed: boolean;
  note: string;
  unit?: 'sen' | 'pct';
  fmtValue?: (v: number) => string;
};

/** A report's chart, its months the report's range picks: a click on one makes it the range. */
export function ReportBarChart({ win, onOpen, ...bars }: BarsProps & { win: ChartWindow | null; onOpen?: (month: string) => void }) {
  const r = useReportRange();
  const inPeriod = (m: string) => r.usable && m >= monthStart(r.from) && m <= monthStart(r.to);
  const running = (m: string) => m === monthStart(r.today);
  const open = (m: string) => {
    r.setRange(m, running(m) ? r.today : monthEnd(m));
    onOpen?.(m);
  };
  return (
    <MonthBars {...bars} span={win ? `${monthAxis(win.from)} – ${monthAxis(win.to)}` : ''} shaded={inPeriod} onPick={open}
      tagOf={(m) => (inPeriod(m) ? 'In the period' : running(m) ? `To ${fmtDate(r.today)}` : null)} />
  );
}

/** The drawing: bars by month in the Finance dress. `shaded`, `tagOf` (what a month's card says beside its name) and `onPick`
    take a month by its first day. */
export function MonthBars({ title, series, months, span, loading, failed, note, shaded, tagOf, onPick, unit = 'sen', fmtValue = fmtSenPlain }: BarsProps & {
  span: string; shaded: (month: string) => boolean; tagOf: (month: string) => string | null; onPick: (month: string) => void;
}) {
  const empty = !loading && !failed && months.every((m) => series.every((x) => m.values[x.key] == null));

  return (
    <section className={s.card} aria-label={`${title} · ${span}`}>
      <div className={s.head}>
        <span className={s.title}>{title}{span ? ` · ${span}` : ''}</span>
        {series.map((x) => (
          <span key={x.key} className={s.legend}><span className={s.swatch} style={{ background: x.color }} aria-hidden />{x.label}</span>
        ))}
      </div>
      {loading && <div className={`skeleton ${s.skeleton}`} aria-busy="true" aria-label="Loading the chart" />}
      {!loading && failed && <p className={s.message}>The chart did not load — the statement below is unaffected.</p>}
      {!loading && !failed && empty && <p className={s.message}>No figures for these months.</p>}
      {!loading && !failed && !empty && (
        <DashboardChart
          labels={months.map((m) => monthAxis(m.month))}
          bars={series.map((x) => ({ key: x.key, label: x.label, color: x.color, values: months.map((m) => m.values[x.key] ?? null) }))}
          height={230}
          unit={unit}
          legend={false}
          phone="scroll"
          ariaLabel={`${title}, month by month`}
          shaded={months.map((m) => shaded(m.month))}
          notes={months.map((m) => m.under)}
          onPick={(i) => onPick(months[i]!.month)}
          pickLabel={(i) => `Open ${monthLong(months[i]!.month)}`}
          hoverCard={(i) => {
            const m = months[i]!;
            const tag = tagOf(m.month);
            return (
              <div className={s.tip}>
                <div className={s.tipHead}><b>{monthLong(m.month)}</b>{tag && <span className={s.tipTag}>{tag}</span>}</div>
                {series.map((x) => (
                  <div key={x.key} className={s.tipRow}>
                    <span className={s.swatch} style={{ background: x.color }} aria-hidden />
                    <span className={s.tipLabel}>{x.label}</span>
                    <span className={s.tipValue}>{m.values[x.key] == null ? '—' : fmtValue(m.values[x.key]!)}</span>
                  </div>
                ))}
                {m.bottom.map((b, k) => (
                  <div key={b.label} className={`${s.tipRow} ${k === 0 ? s.tipBottom : ''}`}>
                    <span className={s.tipLabel}>{b.label}</span>
                    <span className={`${s.tipValue} ${b.loss ? s.loss : ''}`}>{b.value}</span>
                  </div>
                ))}
                <div className={s.tipHint}>Click to open this month</div>
              </div>
            );
          }}
        />
      )}
      <p className={s.note}>{note}</p>
    </section>
  );
}

/** The window's months, oldest first, each read through `pick` (null where the dashboard has none). */
export function chartMonths(win: ChartWindow | null, byMonth: Map<string, DashboardChartPeriod>, pick: (p: DashboardChartPeriod) => Omit<ChartMonth, 'month'> | null): ChartMonth[] {
  if (!win) return [];
  return windowMonths(win).map((month) => {
    const p = byMonth.get(month);
    const got = p ? pick(p) : null;
    return got ? { month, ...got } : { month, values: {}, bottom: [], under: null };
  });
}
