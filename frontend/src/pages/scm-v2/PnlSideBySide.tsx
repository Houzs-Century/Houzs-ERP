// ----------------------------------------------------------------------------
// PnlSideBySide — the company's P&L views side by side, All departments of the
// Department P&L (owner 2026-11-25: 这个 view 我可以select我要看什么view，也可以同时
// 显示两个还是三个; 一张表并排; 2026-12-04: the Overall P&L moved under the
// Department P&L): one table, a column per view on in the P&L views bar — the
// Forecast beside Actual or beside Performance — each with its % of its own sales,
// then the difference, that view less the Forecast. The range's whole months, as
// the Forecast is kept.
//
// Actual (by sales invoice: the books) and Forecast (the targets) on the P&L's own
// rows. Performance (by sales order, All departments' Total) and the Forecast's
// Performance view (the fairs' forecasts; owner 2026-12-04: 「这个没有办法看
// performance vs forecast performance?」) on that view's rows — perfVsForecastLines.ts,
// read by usePerfVsForecast.ts — for a company that sells at fairs or in its showrooms,
// there the sales typed for each place (owner 2026-12-28).
//
// Whole range | By month (the same day: 可以by month 显示两份以上吗？): By month
// puts those columns under each month's name — the Total over the months
// first, then each month newest first, as the P&L's own By month; the range's
// newest 12 months at most. Each period is the server's read for it; a month
// with no forecast leaves its Forecast and differences blank, and says so.
//
// Actual's rows are the P&L's (GET /accounting/reports/pnl-views lays the Forecast
// on its tree). A view the reader may not open is left out, as the bar leaves
// it out. A line or a group is dragged by its name to where it should stand on the
// P&L's one layout (owner 2026-12-28; reports/useLayoutMoves).
// ----------------------------------------------------------------------------

import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { monthEnd, monthStart } from '../../lib/dateRangePresets';
import { useReturnState } from '../../lib/returnState';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { mergeColumns, monthlyDepth, pnlLines } from '../../vendor/scm/lib/report-monthly';
import { linesVisible } from '../../vendor/scm/lib/report-layout';
import { statementColumnsTable, type ReportSheet } from '../../vendor/scm/lib/report-sheet';
import { useForecast } from '../../vendor/scm/lib/forecast-queries';
import { usePnlViews, type PnlViewsPayload } from '../../vendor/scm/lib/pnl-views-queries';
import { ALL_TOTAL } from './departmentPnlAllLines';
import { ordersFromWords } from './departmentPnlParts';
import type { PerformanceOn } from './forecastPerformanceView';
import { keyIn } from './perfVsForecastLines';
import { usePerfVsForecast } from './usePerfVsForecast';
import { useReportTree, type Level } from './ReportLayoutTree';
import { PNL_BY_MONTH, PNL_CHOICES, pnlViewsOf, type SideBySideView } from './reports-catalog';
import { FinanceDateRange } from './reports/FinanceDateRange';
import { useVisibleReports } from './reports/ReportRail';
import {
  ReportExports, ReportHeaderActions, ReportMessage, ReportSwitch, ReportToolbar, Segmented, useReportSubtitle,
} from './reports/reportParts';
import { StatementSkeleton, StatementTable } from './reports/StatementTable';
import { ESTIMATE_NOTE, deptEstimateText, estimateText } from './reports/pnlEstimates';
import { monthName, monthsSpanned, type ColumnTint, type StatementColumn, type StatementLine } from './reports/statementColumns';
import type { LegendItem } from './reports/ColumnLegend';
import { viewsOn } from './reports/laidAgain';
import { CodesSwitch, LevelTool, linesWithCodes, useShowCodes } from './reports/statementTools';
import { AboutFigures, DisplayTools } from './reports/ToolbarPop';
import { ACROSS_BLOCKS, dragHint, useReportDrag } from './reports/useLayoutMoves';
import { useReportRange } from './reports/useReportRange';

type ColumnLook = { label: string; sub: string; mark: NonNullable<StatementColumn['mark']>; tint: ColumnTint | null };
const VIEW_COLUMN: Record<SideBySideView, ColumnLook> = {
  actual: { label: 'Actual', sub: 'by sales invoice', mark: 'petrol', tint: null },
  performance: { label: 'Performance', sub: 'by sales order', mark: 'blue', tint: 'orders' },
  forecast: { label: 'Forecast', sub: 'the targets', mark: 'violet', tint: 'forecast' },
};
const FORECAST_PERFORMANCE: Record<PerformanceOn, ColumnLook> = {
  fairs: { label: 'Forecast Performance', sub: 'by the fairs', mark: 'violet', tint: 'forecast' },
  places: { label: 'Forecast Performance', sub: 'by place', mark: 'violet', tint: 'forecast' },
};
const lookOf = (v: SideBySideView, views: readonly SideBySideView[], on: PerformanceOn): ColumnLook =>
  (v === 'forecast' && views.includes('performance') ? FORECAST_PERFORMANCE[on] : VIEW_COLUMN[v]);

/** The range as one, or month by month. */
export type SideBySideShow = 'range' | 'month';
const SHOW: ReadonlyArray<{ value: SideBySideShow; label: string }> = [
  { value: 'range', label: 'Whole range' },
  { value: 'month', label: 'By month' },
];
/** By month reads at most this many months, the range's newest — as the P&L's own By month. */
export const MONTHS_AT_MOST = 12;

/** A period the table reads: the whole range (no key), or by month the Total or one month. */
export type SideBySidePeriod = { key: string | null; label: string; sub?: string; from: string; to: string };

const monthsLabel = (from: string, to: string): string =>
  (from.slice(0, 7) === to.slice(0, 7) ? monthName(from) : `${monthName(from)} – ${monthName(to)}`);

/** By month's periods: the Total over the months when there are two or more, then each
 *  month, newest first — the range's newest twelve at most; the month still running
 *  says to which day. */
export function monthPeriods(from: string, to: string, today: string): SideBySidePeriod[] {
  const n = Math.min(Math.max(1, monthsSpanned(from, to)), MONTHS_AT_MOST);
  const months = Array.from({ length: n }, (_, i) => monthStart(to, -i));
  const each = months.map((m): SideBySidePeriod => ({
    key: m.slice(0, 7),
    label: monthName(m),
    ...(m <= today && today < monthEnd(m) ? { sub: `to ${fmtDate(today)}` } : {}),
    from: m,
    to: monthEnd(m),
  }));
  if (n < 2) return each;
  return [{ key: 'total', label: 'Total', sub: `${n} months`, from: months[n - 1]!, to: monthEnd(months[0]!) }, ...each];
}

/** What each column is while two views or more stand side by side: each view's colour and what it counts; `on`: what the
 *  Forecast's Performance view is made on. */
export function sideBySideLegend(views: readonly SideBySideView[], on: PerformanceOn): LegendItem[] {
  if (views.length < 2) return [];
  const items = views.map((v): LegendItem => { const look = lookOf(v, views, on); return { tint: look.tint, label: look.label, says: look.sub }; });
  return differencesOf(views).length > 0 ? [...items, { tint: 'difference', label: 'Difference', says: 'the first less the second' }] : items;
}

/** The differences a set of views shows: each less the Forecast where it is on. */
export function differencesOf(views: readonly SideBySideView[]): Array<[SideBySideView, SideBySideView]> {
  if (!views.includes('forecast')) return [];
  return views.filter((v) => v !== 'forecast').map((v): [SideBySideView, SideBySideView] => [v, 'forecast']);
}

/** The table's columns: a view each, then the differences — by month, the lot under each period's name. With two views
    or more each in its colour (owner 2026-12-22 「帮我用颜色区分吧，pnl 那边也是」): Actual plain, Performance blue as the
    Cash Flow's orders, a forecast purple, a difference grey. */
export function sideBySideColumns(views: readonly SideBySideView[], periods: readonly SideBySidePeriod[], on: PerformanceOn): StatementColumn[] {
  const tinted = views.length > 1;
  return periods.flatMap((p) => {
    const group = p.key ? { group: { key: p.key, label: p.label, ...(p.sub ? { sub: p.sub } : {}) } } : {};
    return [
      ...views.map((v): StatementColumn => {
        const look = lookOf(v, views, on);
        return {
          key: keyIn(p.key, v), label: look.label, sub: look.sub, kind: 'period', from: p.from, to: p.to, pct: true, mark: look.mark,
          ...(tinted && look.tint ? { tint: look.tint } : {}), noDrill: true, ...group,
        };
      }),
      ...differencesOf(views).map(([a, b]): StatementColumn => ({
        key: keyIn(p.key, `${a}-${b}`), label: `${VIEW_COLUMN[a].label} − ${VIEW_COLUMN[b].label}`, kind: 'change', from: p.from, to: p.to, pct: false,
        tint: 'difference', ...group,
      })),
    ];
  });
}

/** The views' lines on the P&L's rows, merged — each period's views where its read has
 *  them — and each period's differences worked out on every line a view names, where
 *  the period has both views. */
export function sideBySideLines(reads: ReadonlyArray<{ period: string | null; data: PnlViewsPayload }>, views: readonly SideBySideView[]): StatementLine[] {
  const merged = mergeColumns(reads.flatMap(({ period, data }) => views.flatMap((v) => {
    const side = data[v];
    return side ? [{ key: keyIn(period, v), lines: pnlLines(side) }] : [];
  })));
  const diffs = reads.flatMap(({ period, data }) => differencesOf(views)
    .filter(([a, b]) => data[a] != null && data[b] != null)
    .map(([a, b]) => ({ a: keyIn(period, a), b: keyIn(period, b), key: keyIn(period, `${a}-${b}`) })));
  if (diffs.length === 0) return merged;
  return merged.map((l) => {
    if (l.kind === 'block') return l;
    const cells = { ...l.cells };
    for (const d of diffs) {
      const x = l.cells[d.a]?.amountSen;
      const y = l.cells[d.b]?.amountSen;
      if (x === undefined && y === undefined) continue;
      cells[d.key] = { amountSen: (x ?? 0) - (y ?? 0), pct: null };
    }
    return { ...l, cells };
  });
}

const NOTE = 'Actual is the books: sales as invoiced. Forecast is the targets per account. '
  + 'Each % is of that view’s own sales; the difference is Actual less Forecast.';
const PERF_NOTE: Record<PerformanceOn, string> = {
  fairs: 'Performance is All departments on the sales orders by SO date: sales and cost by product group, the commission bills, '
    + 'merchandise at its rate, each fair’s booth setup in the month it starts, every other figure as booked. Forecast Performance is the Forecast P&L’s Performance view: each fair’s '
    + 'forecast in the month it starts, with Finance’s other lines, else their 3-month average. On the fairs’ lines Performance puts the product groups and the '
    + 'accounts each line stands in for (hover a line). Each % is of that view’s own sales; the difference is Performance less Forecast Performance.',
  places: 'Performance is All departments on the sales orders by SO date: sales and cost by product group, each on the accounts the group sells and costs on, '
    + 'every other figure as the Department P&L’s Performance has it. Forecast Performance is the Forecast P&L’s Performance view: the sales typed for each showroom and Exhibition '
    + '(one with none typed for a month at its 3-month average), with Finance’s other lines, else their 3-month average. '
    + 'Each % is of that view’s own sales; the difference is Performance less Forecast Performance.',
};
const MONTH_NOTE = ' By month: the Total over the months, then each month, newest first.';
const DRAG = {
  parties: false, paused: false, shownBy: 'the Forecast P&L',
  hint: dragHint(ACROSS_BLOCKS, 'every company and the Forecast P&L', 'New groups, names and what each company shows are under Layout, on Actual alone.'),
};

export const PnlSideBySideTab = () => {
  const r = useReportRange();
  const [params, setParams] = useSearchParams();
  const reports = useVisibleReports();
  const views = useMemo(() => pnlViewsOf(params.get('views')).filter((v) => {
    const choice = PNL_CHOICES.find((c) => c.view === v);
    return choice != null && reports.some((x) => x.id === choice.report);
  }), [params, reports]);
  const show: SideBySideShow = params.get(PNL_BY_MONTH.param) === PNL_BY_MONTH.value ? 'month' : 'range';
  const setShow = (v: SideBySideShow) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (v === 'month') next.set(PNL_BY_MONTH.param, PNL_BY_MONTH.value); else next.delete(PNL_BY_MONTH.param);
    return next;
  }, { replace: true });
  const [level, setLevel] = useReturnState<Level>('level', 'all');
  const [showPct, setShowPct] = useReturnState('showPct', true);
  const [showCodes, setShowCodes] = useShowCodes();
  const tree = useReportTree(level);

  const from = r.usable ? monthStart(r.from) : monthStart(r.today);
  const to = r.usable ? monthEnd(r.to) : monthEnd(r.today);
  const periods = useMemo(
    () => (show === 'month' ? monthPeriods(from, to, r.today) : [{ key: null, label: monthsLabel(from, to), from, to }]),
    [show, from, to, r.today],
  );
  const span = periods[0]!;
  const period = monthsLabel(span.from, span.to);
  const partMonths = r.usable && (r.from !== from || r.to !== to);
  const cut = span.from !== from;
  const enough = views.length >= 2;
  const perfMode = views.includes('performance');
  const labels = (vs: readonly SideBySideView[]): string => vs.map((v) => lookOf(v, views, 'fairs').label).join(', ');
  useReportSubtitle(`${period}${partMonths ? ' · whole months' : ''}${cut ? ` · the range’s newest ${MONTHS_AT_MOST} months` : ''} · All departments`
    + `${enough ? ` · ${labels(views)} side by side` : ''}${show === 'month' ? ' · by month' : ''}`);

  const q = usePnlViews(periods, enough && !perfMode);
  const fc = useForecast(enough && perfMode);
  const drag = useReportDrag('pnl', [...q.data.map((d) => d?.layoutAsOf), fc.data?.layout.asOf], DRAG);
  const pf = usePerfVsForecast(periods, enough && perfMode, drag.later);
  const on = pf.on ?? 'fairs';
  const reads = !perfMode && q.complete ? periods.map((p, i) => ({ period: p.key, label: p.label, data: viewsOn(q.data[i]!, drag.later(q.data[i]!.layoutAsOf)) })) : [];
  const perfReads = perfMode ? pf.reads ?? [] : [];
  const got = perfMode
    ? perfReads.map((x, i) => ({ period: x.period, label: periods[i]!.label, forecast: x.forecast != null }))
    : reads.map((x) => ({ period: x.period, label: x.label, forecast: x.data.forecast != null }));
  const sides = views.filter((v) => v !== 'forecast' || got.some((x) => x.forecast));
  const columns = sideBySideColumns(sides, periods, on);
  const legend = sideBySideLegend(sides, on);
  const lines = perfMode ? pf.lines : reads.length > 0 && sides.length > 0 ? drag.ordered(sideBySideLines(reads, sides)) : [];
  const shown = linesVisible(lines, level, tree.open);
  const estimatesOf = new Map(reads.map((x) => [keyIn(x.period, 'actual'), x.data.estimates ?? []]));
  const perfOf = new Map(perfReads.map((x) => [keyIn(x.period, 'performance'), x.perf]));
  const perfEstimate = (code: string | undefined, column: string): Record<string, number> | undefined =>
    (code ? perfOf.get(column)?.estimated[ALL_TOTAL]?.[code] : undefined);
  const estimateOf = (l: StatementLine, c: StatementColumn): string | null => {
    if (!perfMode) return estimateText(estimatesOf.get(c.key), l);
    const byMonth = perfEstimate(l.code, c.key);
    return byMonth ? deptEstimateText(perfOf.get(c.key)!.months.map((ym) => ({ ym, sen: byMonth[ym] ?? 0 }))) : null;
  };
  const anyEstimate = perfMode
    ? lines.some((l) => [...perfOf.keys()].some((k) => perfEstimate(l.code, k) != null))
    : sides.includes('actual') && reads.some((x) => (x.data.estimates?.length ?? 0) > 0);
  const monthsRead = got.filter((x) => x.period !== 'total');
  const noForecast = views.includes('forecast') ? monthsRead.filter((x) => !x.forecast) : [];
  const ordersFrom = perfReads[0]?.perf.ordersFrom;
  const noForecastText = noForecast.length === monthsRead.length ? period : noForecast.map((x) => x.label).join(', ');
  const error = !enough ? null : perfMode ? pf.error : q.failed > 0 ? q.error : null;
  const loading = enough && error == null && (perfMode ? pf.on !== null && pf.reads == null : !q.complete);
  const sheet = (): ReportSheet | null => (lines.length > 0 ? {
    title: 'Department P&L · All departments',
    subtitle: `${period}${show === 'month' ? ' · by month' : ''} · ${labels(sides)} side by side${showPct ? ' · % of each view’s sales beside' : ''}`,
    meta: [{ label: 'Months', value: period }],
    tables: [statementColumnsTable(columns.map((c) => ({
      key: c.key, label: c.label, pct: c.pct && showPct, ...(c.group ? { group: c.group.label } : {}),
    })), linesWithCodes(shown, showCodes))],
  } : null);

  return (
    <>
      <ReportHeaderActions>
        <ReportExports sheet={sheet} fileBase={`pnl-side-by-side${show === 'month' ? '-monthly' : ''}-${span.from.slice(0, 7)}-${span.to.slice(0, 7)}`} />
      </ReportHeaderActions>
      <ReportToolbar>
        <FinanceDateRange label="Months" />
        <Segmented options={SHOW} value={show} onChange={setShow} label="Whole range or by month" />
        <DisplayTools>
          <LevelTool depth={monthlyDepth(lines)} level={level} onLevel={setLevel} />
          <ReportSwitch on={showPct} onChange={setShowPct}>% beside</ReportSwitch>
          <CodesSwitch on={showCodes} onChange={setShowCodes} />
        </DisplayTools>
        <AboutFigures says={lines.length > 0 ? legend.map((x) => `${x.label}: ${x.says}.`) : []} />
      </ReportToolbar>
      {!enough && <ReportMessage>Turn on the Forecast with Actual or Performance above to see them side by side.</ReportMessage>}
      {error != null && (
        <ReportMessage tone="error">The views could not be read — {error instanceof Error ? error.message : String(error)}</ReportMessage>
      )}
      {enough && perfMode && pf.on === null && (
        <ReportMessage>This company does not sell at fairs and has no Showroom project, so its forecast has no Performance view to set beside Performance.</ReportMessage>
      )}
      {loading && <StatementSkeleton label="Working the views out" />}
      {noForecast.length > 0 && (
        <ReportMessage>
          No forecast for {noForecastText} — {perfMode && on === 'fairs' ? 'no fair starts then and ' : ''}the Forecast P&amp;L has none for {noForecast.length === 1 && monthsRead.length > 1 ? 'that month' : 'these months'}.
        </ReportMessage>
      )}
      {lines.length > 0 && (
        <StatementTable
          widthsKey={show === 'month' ? 'pnl-views-month' : 'pnl-views'}
          head="Account"
          columns={columns}
          lines={lines}
          shown={shown}
          level={level}
          tree={tree}
          showPct={showPct}
          showCodes={showCodes}
          finalId="net:net"
          note={`${anyEstimate ? `${ESTIMATE_NOTE} ` : ''}${perfMode ? PERF_NOTE[on] : NOTE}${ordersFrom ? ` ${ordersFromWords(ordersFrom)}` : ''}${show === 'month' ? MONTH_NOTE : ''}`}
          drillKey={`${show}|${span.from}|${span.to}|${sides.join(',')}`}
          ariaLabel="All departments, views side by side"
          estimateOf={estimateOf}
          drag={drag.table}
        />
      )}
    </>
  );
};
