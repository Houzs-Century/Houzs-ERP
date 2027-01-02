// ----------------------------------------------------------------------------
// FinanceDashboard — /scm/finance-dashboard (owner 2026-09-21: the Hookka
// Dashboard, trading edition — P&L, performance P&L, Cost structure by
// product group, cash flow; 两个都可以，做). Read-only cards: the statements'
// ACTUALS (petrol bars) beside the Forecast P&L's TARGETS (red dashed line),
// a figures table under every chart. Every figure comes from ONE read,
// GET /accounting/dashboard, whose actuals are the report routes' own
// builders — the P&L, the Cash Flow, the Performance P&L and the balance
// sheet — so a card can never disagree with its report. The page writes
// nothing.
//
// The rules the Porting Guide learned the hard way: a forecast % divides by
// FORECAST revenue and an actual % by ACTUAL revenue, the vs Forecast row
// compares percentage POINTS; a period not finished wears " *" and the
// legend says why a small figure is not a fall; a period without a
// forecast draws no line (null, never 0); a tooltip carries the RM and the
// % share; the closing stock of the open month is provisional and says so.
//
// In the owner's Claude Design (batch 6 §5.10, step 15): inside the report
// shell — Monthly / Quarterly, From / To and Reset in the toolbar; the cards
// in the Finance dress (tabs as segments, Show pills as chips, the figures
// tables without monospace); a period named "Oct 2026" or "Q3 26", " *" when
// not finished, its hover saying Not finished / Forecast only. The ERP's
// rules above and every card's figures stay as they were.
// ----------------------------------------------------------------------------
import { Fragment, createContext, useContext, useMemo, useState } from 'react';
import { ReportShell } from './reports/ReportShell';
import { ReportMessage, ReportTiles, ReportTool, ReportToolbar, useReportSubtitle, type ReportTile } from './reports/reportParts';
import { HowButton, HowText } from '../../components/scm-v2/OverviewKit';
import { useSmallViewport } from '../../hooks/useSmallViewport';
import { monthName } from './reports/statementColumns';
import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import {
  pctBaseOf, useDashboardForecastMonths, useFinanceDashboard,
  type CompareGroup, type CompareTotals, type CostStructureGroup, type DashboardFigures, type DashboardPeriod, type Granularity, type Ratios,
} from '../../vendor/scm/lib/dashboard-queries';
import { DashboardChart, type ChartLine, type ChartSeries, type DashboardChartProps } from './DashboardChart';
import { useCashFlowForecast } from '../../vendor/scm/lib/cash-flow-forecast-queries';
import { categoryAmounts, categoryRows, forecastSpan, gapOf, periodCashForecasts, periodCategoryForecast, pickCash } from './reports/dashboardForecast';
import { useOnNewDay, useToday } from '../../hooks/useToday';

const errText = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'That was not accepted.');
const soft: React.CSSProperties = { fontSize: 12, color: 'var(--fin-muted)' };
const card: React.CSSProperties = { minWidth: 0, background: 'var(--fin-surface)', border: '1px solid var(--fin-line)', borderRadius: 10, boxShadow: 'var(--fin-card-shadow)', padding: '14px 16px 12px' };
const th: React.CSSProperties = { padding: '7px 10px', fontSize: 12, fontWeight: 600, color: 'var(--fin-text)', background: 'var(--fin-paper)', borderBottom: '1px solid var(--fin-line)', whiteSpace: 'nowrap', textAlign: 'right' };
const td: React.CSSProperties = { padding: '6px 10px', fontSize: 12.5, borderBottom: '1px solid var(--fin-rule-soft)', whiteSpace: 'nowrap', color: 'var(--fin-ink)' };
const num: React.CSSProperties = { textAlign: 'right', fontVariantNumeric: 'tabular-nums' };
const shaded: React.CSSProperties = { background: 'var(--fin-row)', fontWeight: 600 };
const danger = 'var(--fin-late-fg)';
const good = '#2f8a5b';
const input: React.CSSProperties = { height: 30, boxSizing: 'border-box', padding: '0 8px', border: '1px solid var(--fin-line)', borderRadius: 6, background: 'var(--fin-surface)', font: "600 12.5px 'IBM Plex Sans', system-ui, sans-serif", color: 'var(--fin-ink)' };
const phoneInput: React.CSSProperties = { ...input, height: 44, fontSize: 16 };
const resetBtn: React.CSSProperties = { height: 30, padding: '0 12px', border: '1px solid var(--fin-line)', borderRadius: 6, background: 'var(--fin-surface)', color: 'var(--fin-text)', font: "600 12.5px 'IBM Plex Sans', system-ui, sans-serif", cursor: 'pointer' };
const tabBtn = (active: boolean): React.CSSProperties => ({
  height: 26, padding: '0 10px', border: 0, borderRadius: 6, cursor: 'pointer', whiteSpace: 'nowrap',
  font: `${active ? 600 : 500} 12.5px 'IBM Plex Sans', system-ui, sans-serif`,
  background: active ? 'var(--fin-surface)' : 'transparent', color: active ? 'var(--fin-petrol-ink)' : 'var(--fin-detail)',
  boxShadow: active ? '0 1px 2px rgba(17, 24, 16, 0.14)' : 'none',
});
const tabTrack: React.CSSProperties = { display: 'inline-flex', gap: 2, flexWrap: 'wrap', padding: 3, borderRadius: 8, background: 'var(--fin-rule-soft)' };
/** The chart's dress (owner 2026-09-22: 跟 app 的 petrol 主题, then 我不要黑色):
    the theme's own Theme C values (vendor/design-system/tokens.css), as hex
    because SVG presentation attributes take no var(). The ledger's ACTUAL is
    petrol, the app's primary — money in and the assets wear it too; the
    orders' PERFORMANCE is the secondary blue, and the product groups stack in
    blues, amber, sage and greys so none of them wears the actual's petrol;
    the forecast stays red so the target jumps out; one colour a group across
    every card, Bedding = mattress + bedframe. */
const PETROL = '#16695f';
const FOREST = '#2F5D4F';
const BLUE = '#1F3A8A';
const SKY = '#7FA3C9';
const AMBER = '#B76B00';
const SAGE = '#7FA58A';
const SOFT = '#9aa093';
const MIST = '#c8ccc3';
const RED = '#B8331F';
const ACTUAL = PETROL;
const IN = PETROL;
const OUT = AMBER;
const NET = FOREST;
const GROUP_COLORS: Record<string, string> = {
  sofa: BLUE, bedding: SKY, accessories: SAGE, dining: AMBER, others: MIST, service: SOFT,
  mattress: SKY, bedframe: SKY, accessory: SAGE,
};
const colorOf = (key: string): string => GROUP_COLORS[key] ?? MIST;

const pct1 = (part: number, whole: number): number | null => (whole !== 0 ? Math.round((part / whole) * 1000) / 10 : null);
const fmtPct = (p: number | null | undefined): string => (p == null ? '—' : `${p.toFixed(1)}%`);
const fmtRatio = (r: number | null | undefined): string => (r == null ? '—' : r.toFixed(2));
const fmtPp = (pp: number | null): string => (pp == null ? '—' : `${pp > 0 ? '+' : ''}${pp.toFixed(1)} pts`);
const fmtSigned = (sen: number | null): string => (sen == null ? '—' : sen === 0 ? '0.00' : `${sen > 0 ? '+' : ''}${fmtSenPlain(sen)}`);
const fmtOrDash = (sen: number | null | undefined): string => (sen == null ? '—' : fmtSenPlain(sen));
/** A period as the cards name it: a month "Oct 2026", a quarter "Q3 26" (the redesign's names). */
export const periodName = (p: Pick<DashboardPeriod, 'months' | 'label'>): string => {
  const first = p.months[0];
  if (!first) return p.label;
  if (p.months.length === 1) return monthName(first);
  return `Q${Math.floor((Number(first.slice(5, 7)) - 1) / 3) + 1} ${first.slice(2, 4)}`;
};
const labelOf = (p: DashboardPeriod): string => (p.partial && p.actual == null ? `${periodName(p)} (F)` : p.partial ? `${periodName(p)} *` : periodName(p));
const tipHead = (p: DashboardPeriod): string => `${periodName(p)}${p.partial ? (p.actual == null ? ' · Forecast only' : ' · Not finished') : ''}`;


/** A Show pill (owner 2026-09-22: 我要这样的按钮，而不是打勾): a bordered button with the series' colour swatch, pressed = on the chart, dimmed when off. */
const pillBtn = (on: boolean): React.CSSProperties => ({
  display: 'inline-flex', alignItems: 'center', gap: 6, height: 26, boxSizing: 'border-box', padding: '0 10px', borderRadius: 999, cursor: 'pointer',
  font: "600 12px 'IBM Plex Sans', system-ui, sans-serif", whiteSpace: 'nowrap',
  border: `1px solid ${on ? 'var(--fin-petrol-line)' : 'var(--fin-line)'}`, background: on ? 'var(--fin-info-bg)' : 'var(--fin-surface)', color: on ? 'var(--fin-info-fg)' : 'var(--fin-muted)',
});
const ShowPills = ({ options, on, onToggle, onAll, onNone }: { options: Array<{ key: string; label: string; color: string }>; on: Set<string>; onToggle: (k: string) => void; onAll: () => void; onNone: () => void }) => {
  const finger = useSmallViewport() ? { height: 38, fontSize: 13 } : {};
  const offCount = options.filter((o) => !on.has(o.key)).length;
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 'var(--space-2)', alignItems: 'center' }}>
      <span style={soft}>Show</span>
      {options.map((o) => {
        const isOn = on.has(o.key);
        return (
          <button key={o.key} type="button" aria-pressed={isOn} aria-label={`Show ${o.label}`} title={isOn ? `Hide ${o.label} from the chart` : `Show ${o.label} on the chart`} style={{ ...pillBtn(isOn), ...finger }} onClick={() => onToggle(o.key)}>
            <span style={{ width: 8, height: 8, background: isOn ? o.color : 'var(--fin-line)', borderRadius: 2, display: 'inline-block' }} />{o.label}
          </button>
        );
      })}
      {offCount > 0 && <button type="button" style={{ ...pillBtn(false), ...finger, color: 'var(--fin-petrol)' }} onClick={onAll}>Show all</button>}
      {offCount < options.length && <button type="button" style={{ ...pillBtn(false), ...finger, color: 'var(--fin-muted)' }} onClick={onNone}>Clear</button>}
    </div>
  );
};

const Tabs = ({ options, value, onChange }: { options: Array<{ key: string; label: string }>; value: string; onChange: (k: string) => void }) => {
  const finger = useSmallViewport() ? { height: 38, padding: '0 12px', fontSize: 14 } : {};
  return (
    <div role="tablist" style={tabTrack}>
      {options.map((o) => (
        <button key={o.key} type="button" role="tab" aria-selected={o.key === value} style={{ ...tabBtn(o.key === value), ...finger }} onClick={() => onChange(o.key)}>{o.label}</button>
      ))}
    </div>
  );
};

const OnePeriod = createContext<{ at: number; pick: (i: number) => void } | null>(null);
const useShown = (periods: DashboardPeriod[]): number[] => {
  const one = useContext(OnePeriod);
  return one ? [one.at] : periods.map((_, i) => i);
};
const PeriodChart = ({ periods, ...chart }: { periods: DashboardPeriod[] } & Omit<DashboardChartProps, 'labels' | 'phone' | 'shaded' | 'onPick' | 'pickLabel'>) => {
  const one = useContext(OnePeriod);
  return (
    <DashboardChart {...chart} labels={periods.map(labelOf)} phone="fit"
      shaded={one ? periods.map((_, i) => i === one.at) : undefined}
      onPick={one ? one.pick : undefined}
      pickLabel={(i) => `Show the figures of ${periodName(periods[i]!)}`} />
  );
};

type TableRow = { id: string; label: string; cells: string[]; tone?: Array<'good' | 'bad' | null>; strong?: boolean };
const FiguresTable = ({ periods, rows, ariaLabel }: { periods: DashboardPeriod[]; rows: TableRow[]; ariaLabel: string }) => {
  const shown = useShown(periods);
  return (
    <div style={{ overflowX: 'auto', marginTop: 'var(--space-2)' }}>
      <table aria-label={ariaLabel} style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead>
          <tr>
            <th style={{ ...th, textAlign: 'left' }} />
            {shown.map((i) => <th key={periods[i]!.key} style={th}>{labelOf(periods[i]!)}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} data-row={r.id} style={r.strong ? shaded : undefined}>
              <td style={{ ...td, whiteSpace: 'normal', fontWeight: r.strong ? 600 : undefined }}>{r.label}</td>
              {shown.map((i) => {
                const tone = r.tone?.[i] ?? null;
                return <td key={i} style={{ ...td, ...num, color: tone === 'good' ? good : tone === 'bad' ? danger : undefined }}>{r.cells[i]}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/* The side-by-side table (owner 2026-09-29: comparison 可以是左右左右吗？像我给你
   的 sample，不要上下): the periods across, each split into its readings side by
   side (Actual | Performance | Forecast), a row per line with the grey % beside
   a figure — the sample's dress — and the gaps under them, one figure per
   period across the period's columns. The label column stays put while the
   periods scroll. */
type SideSource = { key: string; label: string };
type SideCell = { text: string; pct: number | null };
type SideRow = { id: string; label: string; strong?: boolean; cells: SideCell[][] };
const periodEdge = '1px solid var(--fin-rule)';
const stickyLabel: React.CSSProperties = { position: 'sticky', left: 0, zIndex: 1, background: 'var(--fin-surface)' };
const pctDress: React.CSSProperties = { fontSize: 11, color: 'var(--fin-muted)', marginLeft: 6 };
const SideBySideTable = ({ periods, sources, rows, spans, ariaLabel }: { periods: DashboardPeriod[]; sources: SideSource[]; rows: SideRow[]; spans: TableRow[]; ariaLabel: string }) => {
  const shown = useShown(periods);
  const one = useContext(OnePeriod) !== null;
  const tight = one ? { padding: '7px 6px' } : {};
  const label = one ? { ...stickyLabel, whiteSpace: 'normal' as const } : stickyLabel;
  return (
    <div style={{ overflowX: 'auto', marginTop: 'var(--space-2)' }}>
      <table aria-label={ariaLabel} style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead>
          <tr>
            <th rowSpan={2} style={{ ...th, ...stickyLabel, textAlign: 'left' }} />
            {shown.map((i) => <th key={periods[i]!.key} colSpan={sources.length} style={{ ...th, textAlign: 'center', borderLeft: periodEdge }}>{labelOf(periods[i]!)}</th>)}
          </tr>
          <tr>
            {shown.map((i) => sources.map((x, j) => (
              <th key={`${periods[i]!.key}:${x.key}`} data-source={x.key} style={{ ...th, ...tight, whiteSpace: one ? 'normal' : 'nowrap', textAlign: 'right', fontWeight: 500, color: 'var(--fin-muted)', borderLeft: j === 0 ? periodEdge : undefined }}>{x.label}</th>
            )))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} data-row={r.id} style={r.strong ? shaded : undefined}>
              <td style={{ ...td, ...label, ...tight, ...(r.strong ? shaded : {}), fontWeight: r.strong ? 600 : undefined }}>{r.label}</td>
              {shown.map((i) => (r.cells[i] ?? []).map((c, j) => (
                <td key={`${String(i)}:${String(j)}`} data-cell={`${periods[i]?.key ?? i}:${sources[j]?.key ?? j}`} style={{ ...td, ...num, ...tight, borderLeft: j === 0 ? periodEdge : undefined }}>
                  <span data-v="">{c.text}</span>
                  {c.pct != null && <span data-pct="" style={one ? { ...pctDress, display: 'block', marginLeft: 0 } : pctDress}>{fmtPct(c.pct)}</span>}
                </td>
              )))}
            </tr>
          ))}
          {spans.map((r) => (
            <tr key={r.id} data-row={r.id}>
              <td style={{ ...td, ...label, ...tight }}>{r.label}</td>
              {shown.map((i) => {
                const tone = r.tone?.[i] ?? null;
                return <td key={i} colSpan={sources.length} style={{ ...td, ...num, ...tight, borderLeft: periodEdge, color: tone === 'good' ? good : tone === 'bad' ? danger : undefined }}>{r.cells[i]}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const CardShell = ({ title, how, controls, children }: { title: string; how: readonly string[] | null; controls?: React.ReactNode; children: React.ReactNode }) => {
  const [explained, setExplained] = useState(false);
  return (
    <section style={card} aria-label={title}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap', marginBottom: 'var(--space-2)' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
          <h2 style={{ fontSize: 15, fontWeight: 600, margin: 0, color: 'var(--fin-ink)' }}>{title}</h2>
          {how && <HowButton about={title} open={explained} onToggle={() => setExplained((x) => !x)} />}
        </span>
        <span style={{ flex: 1 }} />
        {controls}
      </div>
      {how && explained && <div style={{ margin: '0 -16px var(--space-2)' }}><HowText how={how} /></div>}
      {children}
    </section>
  );
};


type Metric = { key: string; label: string; of: (f: DashboardFigures) => number; higherIsBetter: boolean };
const METRICS: Metric[] = [
  { key: 'revenue', label: 'Revenue', of: (f) => f.salesSen, higherIsBetter: true },
  { key: 'cogs', label: 'COGS', of: (f) => f.costOfSalesSen, higherIsBetter: false },
  { key: 'gp', label: 'Gross Profit', of: (f) => f.grossProfitSen, higherIsBetter: true },
  { key: 'staff', label: 'Staff Cost', of: (f) => f.staffCostSen, higherIsBetter: false },
  { key: 'other', label: 'Other Expenses', of: (f) => f.otherExpensesSen, higherIsBetter: false },
  { key: 'net', label: 'Net Profit', of: (f) => f.netProfitSen, higherIsBetter: true },
];
const IS_SOURCES: SideSource[] = [{ key: 'actual', label: 'Actual' }, { key: 'forecast', label: 'Forecast' }];

const IncomeStatementCard = ({ periods }: { periods: DashboardPeriod[] }) => {
  const [metricKey, setMetricKey] = useState('revenue');
  const metric = METRICS.find((m) => m.key === metricKey) ?? METRICS[0]!;
  const actual = periods.map((p) => (p.actual ? metric.of(p.actual) : null));
  const forecast = periods.map((p) => (p.forecast ? metric.of(p.forecast) : null));
  const actualPct = periods.map((p) => (p.actual ? pct1(metric.of(p.actual), pctBaseOf(p.actual)) : null));
  const forecastPct = periods.map((p) => (p.forecast ? pct1(metric.of(p.forecast), pctBaseOf(p.forecast)) : null));
  const gap = periods.map((_, i) => (actual[i] != null && forecast[i] != null ? actual[i]! - forecast[i]! : null));
  const gapPp = periods.map((_, i) => (actualPct[i] != null && forecastPct[i] != null ? Math.round((actualPct[i]! - forecastPct[i]!) * 10) / 10 : null));
  const tone = (g: number | null): 'good' | 'bad' | null => (g == null || g === 0 ? null : (metric.higherIsBetter ? g > 0 : g < 0) ? 'good' : 'bad');
  const vsLast = periods.map((_, i) => {
    const cur = actual[i]; const prev = i > 0 ? actual[i - 1] : null;
    return cur != null && prev != null && prev !== 0 ? Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10 : null;
  });
  const bars: ChartSeries[] = [{ key: 'actual', label: `Actual ${metric.label}`, color: ACTUAL, values: actual, tips: periods.map((p, i) => (actual[i] == null ? null : `${tipHead(p)} · Actual ${metric.label}: RM ${fmtSenPlain(actual[i])} (${fmtPct(actualPct[i])} of revenue)`)) }];
  const lines: ChartLine[] = [{ key: 'forecast', label: `Forecast ${metric.label}`, color: RED, dashed: true, values: forecast, tips: periods.map((p, i) => (forecast[i] == null ? null : `${tipHead(p)} · Forecast ${metric.label}: RM ${fmtSenPlain(forecast[i])} (${fmtPct(forecastPct[i])} of forecast revenue)`)) }];
  /* The table, side by side (owner 2026-09-29: Income Statement 也改 — the sample's
     own shape): every line of the statement a row — Revenue, COGS, Gross
     Profit, Staff Cost, Other Expenses, Net Profit — and under each period
     Actual | Forecast, the grey % beside a figure its share of THAT reading's
     revenue (an actual of ACTUAL revenue, a forecast of FORECAST revenue —
     never mixed). The tab's metric keeps its gaps below, one figure a period. */
  const isRows: SideRow[] = METRICS.map((m) => ({
    id: `is:${m.key}`, label: m.label, strong: m.key === 'revenue' || m.key === 'gp' || m.key === 'net',
    cells: periods.map((p) => [
      { text: fmtOrDash(p.actual ? m.of(p.actual) : null), pct: p.actual && m.key !== 'revenue' ? pct1(m.of(p.actual), pctBaseOf(p.actual)) : null },
      { text: fmtOrDash(p.forecast ? m.of(p.forecast) : null), pct: p.forecast && m.key !== 'revenue' ? pct1(m.of(p.forecast), pctBaseOf(p.forecast)) : null },
    ]),
  }));
  const lastWord = periods.length > 0 && periods[0]!.months.length > 1 ? 'vs last quarter' : 'vs last month';
  const gaps: TableRow[] = [
    { id: 'vs-forecast', label: `${metric.label} vs Forecast (RM)`, cells: gap.map(fmtSigned), tone: gap.map(tone) },
    ...(metric.key === 'revenue' ? [] : [{ id: 'vs-forecast-pp', label: `${metric.label} vs Forecast (points of revenue)`, cells: gapPp.map(fmtPp), tone: gapPp.map((g) => tone(g)) }]),
    { id: 'vs-last', label: `${metric.label} ${lastWord}`, cells: vsLast.map((v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`)) },
  ];
  return (
    <CardShell title="Income Statement" how={['The grey % is the share of that column’s own revenue.', '"vs Forecast (points of revenue)" compares the two percentages: 42% against 40% is +2.0 points.']} controls={<Tabs options={METRICS} value={metricKey} onChange={setMetricKey} />}>
      <PeriodChart periods={periods} bars={bars} lines={lines} ariaLabel={`${metric.label} — actual bars, forecast line`} />
      <SideBySideTable periods={periods} sources={IS_SOURCES} rows={isRows} spans={gaps} ariaLabel="Income statement figures" />
    </CardShell>
  );
};


type CompareMetric = 'sales' | 'gp' | 'gpPct';
const COMPARE_METRICS: Array<{ key: CompareMetric; label: string }> = [{ key: 'sales', label: 'Sales' }, { key: 'gp', label: 'Gross profit' }, { key: 'gpPct', label: 'GP %' }];
const PERF = BLUE;
const fmtSignedPct = (p: number | null): string => (p == null ? '—' : `${p > 0 ? '+' : ''}${p.toFixed(1)}%`);
const gapPct = (a: number | null, b: number | null): number | null => (a == null || b == null || b === 0 ? null : Math.round(((a - b) / Math.abs(b)) * 1000) / 10);
const gapSen = (a: number | null, b: number | null): number | null => (a == null || b == null ? null : a - b);
const toneUp = (g: number | null): 'good' | 'bad' | null => (g == null || g === 0 ? null : g > 0 ? 'good' : 'bad');

/** Owner 2026-09-22: actual (the ledger, petrol) and performance (the orders,
    blue) as bars side by side, the forecast a red dashed line — per product
    group, or All. On All the performance bar stacks the groups so the mix
    stays visible. Sales has three readings; gross profit and GP % have two —
    the ledger's cost of sales is periodic, one figure, never per group, so no
    actual GP is invented here. */
const PERFORMANCE_HOW = [
  'Actual (P&L): the sales the books recorded for each group, the same figure as on the P&L.',
  'Performance (SO): the Sales Orders dated in the period, delivered or not, with their sales and cost.',
  'Forecast: the Forecast P&L for the same groups. Bedding is mattresses and bed frames together.',
  'The books hold one cost of sales for the whole company, so gross profit compares the orders with the forecast only.',
  'The grey %: on Sales, the group’s share of that column’s sales; on Gross profit, the margin.',
];
const PerformanceCard = ({ periods, groups }: { periods: DashboardPeriod[]; groups: Array<{ key: string; label: string }> }) => {
  const [metric, setMetric] = useState<CompareMetric>('sales');
  const [groupKey, setGroupKey] = useState('all');
  const present = groups.filter((g) => periods.some((p) => p.compare?.groups.some((x) => x.key === g.key)));
  const groupOf = (p: DashboardPeriod, key: string): CompareGroup | undefined => p.compare?.groups.find((g) => g.key === key);
  const figures: Array<CompareTotals | null> = periods.map((p) => (p.compare ? (groupKey === 'all' ? p.compare.totals : groupOf(p, groupKey) ?? null) : null));
  const read = (f: (x: CompareTotals) => number | null): Array<number | null> => figures.map((x) => (x ? f(x) : null));
  const actualSales = read((x) => x.actualSalesSen);
  const perfSales = read((x) => x.performanceSalesSen);
  const perfCost = read((x) => x.performanceCostSen);
  const perfGp = read((x) => x.performanceGpSen);
  const perfGpPct = read((x) => x.performanceGpPct);
  const forecastSales = read((x) => x.forecastSalesSen);
  const forecastCost = read((x) => x.forecastCostSen);
  const forecastGp = read((x) => x.forecastGpSen);
  const forecastGpPct = read((x) => x.forecastGpPct);
  const metricLabel = COMPARE_METRICS.find((m) => m.key === metric)?.label ?? '';
  const groupLabel = groupKey === 'all' ? 'All groups' : present.find((g) => g.key === groupKey)?.label ?? groupKey;
  const perfOf = (g: CompareGroup): number | null => (metric === 'sales' ? g.performanceSalesSen : metric === 'gp' ? g.performanceGpSen : g.performanceGpPct);

  const perfBars: ChartSeries[] = groupKey === 'all' && metric !== 'gpPct'
    ? present.map((g) => ({
      key: g.key, label: g.label, color: colorOf(g.key), stack: 'performance',
      values: periods.map((p) => { const x = groupOf(p, g.key); return x ? perfOf(x) : null; }),
      tips: periods.map((p) => { const x = groupOf(p, g.key); return x && x.performanceSalesSen != null ? `${tipHead(p)} · Performance · ${g.label}: sales RM ${fmtSenPlain(x.performanceSalesSen)} · cost RM ${fmtSenPlain(x.performanceCostSen ?? 0)} · GP ${fmtPct(x.performanceGpPct)}` : null; }),
    }))
    : [{ key: 'performance', label: `Performance ${metricLabel}`, color: PERF, values: metric === 'sales' ? perfSales : metric === 'gp' ? perfGp : perfGpPct }];
  const bars: ChartSeries[] = metric === 'sales'
    ? [{ key: 'actual', label: 'Actual sales (P&L)', color: ACTUAL, values: actualSales, tips: periods.map((p, i) => (actualSales[i] == null ? null : `${tipHead(p)} · Actual sales (P&L) · ${groupLabel}: RM ${fmtSenPlain(actualSales[i])}`)) }, ...perfBars]
    : perfBars;
  const lines: ChartLine[] = [
    metric === 'sales'
      ? { key: 'forecast-sales', label: 'Forecast sales', color: RED, dashed: true, values: forecastSales }
      : metric === 'gp'
        ? { key: 'forecast-gp', label: 'Forecast gross profit', color: RED, dashed: true, values: forecastGp }
        : { key: 'forecast-gp-pct', label: 'Forecast GP %', color: RED, dashed: true, values: forecastGpPct },
  ];

  /* The table, side by side (owner 2026-09-29: comparison 可以是左右左右吗？像我给
     你的 sample，不要上下): under each period the readings the metric has —
     Actual | Performance | Forecast on Sales, Performance | Forecast on gross
     profit and GP % (no actual GP per group: the ledger's cost of sales is one
     periodic figure). A row per group on All with the total under them, the
     one group otherwise. The grey % beside a figure is the group's share of
     that column's sales on Sales, and the margin on Gross profit. The gaps
     stay below, one figure per period for the tab's scope. */
  const sources: SideSource[] = metric === 'sales'
    ? [{ key: 'actual', label: 'Actual (P&L)' }, { key: 'performance', label: 'Performance (SO)' }, { key: 'forecast', label: 'Forecast' }]
    : [{ key: 'performance', label: 'Performance (SO)' }, { key: 'forecast', label: 'Forecast' }];
  type SalesSide = 'actual' | 'performance' | 'forecast';
  const salesOf = (t: CompareTotals | null, side: SalesSide): number | null =>
    (t == null ? null : side === 'actual' ? t.actualSalesSen : side === 'performance' ? t.performanceSalesSen : t.forecastSalesSen);
  const lineCells = (of: (p: DashboardPeriod) => CompareTotals | null, share: boolean): SideCell[][] => periods.map((p) => {
    const x = of(p);
    if (metric === 'sales') {
      const whole = p.compare ? p.compare.totals : null;
      return (['actual', 'performance', 'forecast'] as const).map((side) => {
        const v = salesOf(x, side);
        const w = salesOf(whole, side);
        return { text: fmtOrDash(v), pct: share && v != null && w != null ? pct1(v, w) : null };
      });
    }
    if (metric === 'gp') {
      return [
        { text: fmtOrDash(x ? x.performanceGpSen : null), pct: x && x.performanceGpSen != null ? x.performanceGpPct : null },
        { text: fmtOrDash(x ? x.forecastGpSen : null), pct: x && x.forecastGpSen != null ? x.forecastGpPct : null },
      ];
    }
    return [{ text: fmtPct(x ? x.performanceGpPct : null), pct: null }, { text: fmtPct(x ? x.forecastGpPct : null), pct: null }];
  });
  const sideRows: SideRow[] = groupKey === 'all'
    ? [
      ...present.map((g) => ({ id: `perf:${g.key}`, label: g.label, cells: lineCells((p) => groupOf(p, g.key) ?? null, true) })),
      { id: 'perf:total', label: 'Total', strong: true, cells: lineCells((p) => (p.compare ? p.compare.totals : null), false) },
    ]
    : [{ id: `perf:${groupKey}`, label: groupLabel, strong: true, cells: lineCells((p) => groupOf(p, groupKey) ?? null, true) }];
  if (metric === 'gp') {
    sideRows.push({
      id: 'perf:cost', label: groupKey === 'all' ? 'Total cost' : 'Cost',
      cells: periods.map((_, i) => [{ text: fmtOrDash(perfCost[i] ?? null), pct: null }, { text: fmtOrDash(forecastCost[i] ?? null), pct: null }]),
    });
  }
  const spans: TableRow[] = metric === 'sales'
    ? [
      { id: 'actual-vs-forecast', label: 'Actual vs Forecast (RM)', cells: periods.map((_, i) => fmtSigned(gapSen(actualSales[i] ?? null, forecastSales[i] ?? null))), tone: periods.map((_, i) => toneUp(gapSen(actualSales[i] ?? null, forecastSales[i] ?? null))) },
      { id: 'actual-vs-forecast-pct', label: 'Actual vs Forecast (%)', cells: periods.map((_, i) => fmtSignedPct(gapPct(actualSales[i] ?? null, forecastSales[i] ?? null))), tone: periods.map((_, i) => toneUp(gapPct(actualSales[i] ?? null, forecastSales[i] ?? null))) },
      { id: 'performance-vs-forecast', label: 'Performance vs Forecast (RM)', cells: periods.map((_, i) => fmtSigned(gapSen(perfSales[i] ?? null, forecastSales[i] ?? null))), tone: periods.map((_, i) => toneUp(gapSen(perfSales[i] ?? null, forecastSales[i] ?? null))) },
      { id: 'performance-vs-forecast-pct', label: 'Performance vs Forecast (%)', cells: periods.map((_, i) => fmtSignedPct(gapPct(perfSales[i] ?? null, forecastSales[i] ?? null))), tone: periods.map((_, i) => toneUp(gapPct(perfSales[i] ?? null, forecastSales[i] ?? null))) },
      { id: 'actual-vs-performance', label: 'Actual vs Performance (RM)', cells: periods.map((_, i) => fmtSigned(gapSen(actualSales[i] ?? null, perfSales[i] ?? null))) },
    ]
    : metric === 'gp'
      ? [
        { id: 'gp-vs-forecast', label: 'vs Forecast (RM)', cells: periods.map((_, i) => fmtSigned(gapSen(perfGp[i] ?? null, forecastGp[i] ?? null))), tone: periods.map((_, i) => toneUp(gapSen(perfGp[i] ?? null, forecastGp[i] ?? null))) },
        { id: 'gp-vs-forecast-pct', label: 'vs Forecast (%)', cells: periods.map((_, i) => fmtSignedPct(gapPct(perfGp[i] ?? null, forecastGp[i] ?? null))), tone: periods.map((_, i) => toneUp(gapPct(perfGp[i] ?? null, forecastGp[i] ?? null))) },
      ]
      : [
        { id: 'gp-pct-vs-forecast', label: 'vs Forecast (points)', cells: periods.map((_, i) => fmtPp(perfGpPct[i] != null && forecastGpPct[i] != null ? Math.round((perfGpPct[i]! - forecastGpPct[i]!) * 10) / 10 : null)), tone: periods.map((_, i) => toneUp(perfGpPct[i] != null && forecastGpPct[i] != null ? perfGpPct[i]! - forecastGpPct[i]! : null)) },
      ];
  return (
    <CardShell title="Performance vs forecast by product group" how={PERFORMANCE_HOW} controls={<Tabs options={COMPARE_METRICS} value={metric} onChange={(k) => setMetric(k as CompareMetric)} />}>
      <div style={{ marginBottom: 'var(--space-2)' }}>
        <Tabs options={[{ key: 'all', label: 'All' }, ...present]} value={groupKey} onChange={setGroupKey} />
      </div>
      <PeriodChart periods={periods} bars={bars} lines={lines} unit={metric === 'gpPct' ? 'pct' : 'sen'} ariaLabel={`${metricLabel} — ${groupLabel}: actual and performance bars, forecast line`} />
      <SideBySideTable periods={periods} sources={sources} rows={sideRows} spans={spans} ariaLabel="Performance figures" />
    </CardShell>
  );
};


type Measure = 'spend' | 'purchase' | 'closingStock';
const MEASURES: Array<{ key: Measure; label: string }> = [{ key: 'spend', label: 'Spend' }, { key: 'purchase', label: 'Purchase' }, { key: 'closingStock', label: 'Closing stock' }];
const measureOf = (g: CostStructureGroup, m: Measure): number => (m === 'spend' ? g.spendSen : m === 'purchase' ? g.purchaseSen : g.closingStockSen);

const COST_HOW = [
  'Spend: what the ordered goods of each group cost.',
  'Purchase: what was bought for each group in the period. Its dashed line is the forecast for the groups shown.',
  'Closing stock: the value of the stock of each group on the last day of the period.',
  'Bedding is mattresses and bed frames together.',
];
const CostStructureCard = ({ periods, groups }: { periods: DashboardPeriod[]; groups: Array<{ key: string; label: string }> }) => {
  const [measure, setMeasure] = useState<Measure>('spend');
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(groups.map((g) => g.key)));
  const groupOf = (p: DashboardPeriod, key: string) => p.costStructure?.groups.find((g) => g.key === key);
  const present = groups.filter((g) => g.key !== 'others' || periods.some((p) => groupOf(p, g.key) != null));
  const onGroups = present.filter((g) => ticked.has(g.key));
  const bars: ChartSeries[] = onGroups.map((g) => ({
    key: g.key, label: g.label, color: colorOf(g.key),
    values: periods.map((p) => (p.costStructure ? measureOf(groupOf(p, g.key) ?? { key: g.key, label: g.label, spendSen: 0, purchaseSen: 0, closingStockSen: 0 }, measure) : null)),
  }));
  /* The forecast's purchase per group — the Forecast P&L's cost of sales through each group's purchase accounts, the compare's own reading (#4206) — summed over the groups on the chart, so the line follows the pills: one group on, that group's forecast; all on, the groups' total (owner 2026-09-22: 做2). Null where the period has no forecast; Service is no cost group, so its purchase account stays out here as it does in the bars. */
  const forecastPurchase = periods.map((p) => {
    if (!p.compare || onGroups.length === 0) return null;
    let sum = 0; let any = false;
    for (const g of onGroups) {
      const v = p.compare.groups.find((x) => x.key === g.key)?.forecastCostSen;
      if (v != null) { sum += v; any = true; }
    }
    return any ? sum : null;
  });
  const onLabel = onGroups.length === present.length ? 'all groups' : onGroups.map((g) => g.label).join(' + ');
  const lines: ChartLine[] = measure === 'purchase'
    ? [{ key: 'forecast', label: 'Forecast purchase', color: RED, dashed: true, values: forecastPurchase, tips: periods.map((p, i) => (forecastPurchase[i] == null ? null : `${tipHead(p)} · Forecast purchase (${onLabel}): RM ${fmtSenPlain(forecastPurchase[i])}`)) }]
    : [];
  const rows: TableRow[] = [
    ...present.map((g) => ({ id: g.key, label: g.label, cells: periods.map((p) => (p.costStructure ? fmtSenPlain(measureOf(groupOf(p, g.key) ?? { key: g.key, label: g.label, spendSen: 0, purchaseSen: 0, closingStockSen: 0 }, measure)) : '—')) })),
    { id: 'total', label: 'TOTAL', strong: true, cells: periods.map((p) => (p.costStructure ? fmtSenPlain(p.costStructure.groups.reduce((s, g) => s + measureOf(g, measure), 0)) : '—')) },
    ...(measure === 'purchase' ? [{ id: 'forecast-purchase', label: `Forecast purchase (${onLabel})`, cells: forecastPurchase.map(fmtOrDash) }] : []),
  ];
  const toggle = (key: string) => setTicked((t) => { const n = new Set(t); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  return (
    <CardShell title="Cost structure by product group" how={COST_HOW} controls={<Tabs options={MEASURES} value={measure} onChange={(k) => setMeasure(k as Measure)} />}>
      <ShowPills options={present.map((g) => ({ key: g.key, label: g.label, color: colorOf(g.key) }))} on={ticked} onToggle={toggle} onAll={() => setTicked(new Set(present.map((g) => g.key)))} onNone={() => setTicked(new Set())} />
      <PeriodChart periods={periods} bars={bars} stacked lines={lines} ariaLabel={`${MEASURES.find((m) => m.key === measure)?.label ?? ''} per product group`} />
      <FiguresTable periods={periods} rows={rows} ariaLabel="Cost structure figures" />
    </CardShell>
  );
};


const CASH_TABS = [{ key: 'in', label: 'In' }, { key: 'out', label: 'Out' }, { key: 'net', label: 'Net' }];
const CASH_SOURCES = [{ key: 'pnl', label: 'P&L forecast' }, { key: 'docs', label: 'Orders & bills' }];
const DETAIL_SOURCES = [{ key: 'actual', label: 'Actual' }, { key: 'forecast', label: 'Forecast' }];

const CASH_HOW = [
  'The two dashed lines are forecasts of the same figure.',
  'P&L: the Forecast P&L turned into cash.',
  'Orders & bills: the money customers still owe and the bills still to pay, from this month on.',
  '"vs forecast" is actual less forecast.',
];
const CashFlowCard = ({ periods }: { periods: DashboardPeriod[] }) => {
  const [tab, setTab] = useState('in');
  const [detail, setDetail] = useState(false);
  const pick = (p: DashboardPeriod): number | null => (p.cashFlow ? (tab === 'in' ? p.cashFlow.inSen : tab === 'out' ? p.cashFlow.outSen : p.cashFlow.netSen) : null);
  const color = tab === 'in' ? IN : tab === 'out' ? OUT : NET;
  const bars: ChartSeries[] = [{ key: tab, label: `Cash ${tab}`, color, values: periods.map(pick) }];
  const span = useMemo(() => forecastSpan(periods), [periods]);
  const fq = useCashFlowForecast(span.from, span.to, false);
  const fc = periods.map((p) => periodCashForecasts(p.months, fq.data));
  const tabName = tab === 'in' ? 'Cash in' : tab === 'out' ? 'Cash out' : 'Net';
  const pnl = fc.map((x) => pickCash(x.pnl, tab));
  const docs = fc.map((x) => pickCash(x.docs, tab));
  const forecastLines: ChartLine[] = [
    { key: 'fc-pnl', label: `${tabName} forecast (P&L)`, color: RED, dashed: true, values: pnl, tips: periods.map((p, i) => (pnl[i] == null ? null : `${tipHead(p)} · ${tabName} forecast (P&L): RM ${fmtSenPlain(pnl[i])}`)) },
    { key: 'fc-docs', label: `${tabName} forecast (orders & bills)`, color: BLUE, dashed: true, values: docs, tips: periods.map((p, i) => (docs[i] == null ? null : `${tipHead(p)} · ${tabName} forecast (orders & bills): RM ${fmtSenPlain(docs[i])}`)) },
  ];
  const lines = forecastLines.filter((l) => l.values.some((v) => v != null));
  const forecastRows: TableRow[] = [
    { id: 'fc-pnl', label: `${tabName} forecast (P&L)`, cells: pnl.map(fmtOrDash) },
    { id: 'vs-pnl', label: 'vs forecast (P&L)', cells: periods.map((p, i) => fmtOrDash(gapOf(pick(p), pnl[i] ?? null))) },
    { id: 'fc-docs', label: `${tabName} forecast (orders & bills)`, cells: docs.map(fmtOrDash) },
    { id: 'vs-docs', label: 'vs forecast (orders & bills)', cells: periods.map((p, i) => fmtOrDash(gapOf(pick(p), docs[i] ?? null))) },
  ];
  const [source, setSource] = useState('pnl');
  const forecastTrees = (source === 'pnl' ? fq.data?.months : fq.data?.docs?.months) ?? [];
  const cats = categoryRows([...periods.map((p) => p.cashFlow?.tree ?? []), ...forecastTrees.map((m) => m.report.layout.tree)]);
  const actualCats = periods.map((p) => (p.cashFlow ? categoryAmounts(p.cashFlow.tree) : null));
  const forecastCats = periods.map((p) => periodCategoryForecast(p.months, forecastTrees));
  const detailRows: SideRow[] = cats.map((c) => ({
    id: `cat:${c.id}`, label: c.depth === 0 ? c.label : `· ${c.label}`, strong: c.depth === 0,
    cells: periods.map((_, i) => [
      { text: actualCats[i] ? fmtSenPlain(actualCats[i].get(c.id) ?? 0) : '—', pct: null },
      { text: forecastCats[i] ? fmtSenPlain(forecastCats[i].get(c.id) ?? 0) : '—', pct: null },
    ]),
  }));
  const rows: TableRow[] = [
    { id: 'in', label: 'Cash in', cells: periods.map((p) => fmtOrDash(p.cashFlow?.inSen)), strong: tab === 'in' },
    { id: 'out', label: 'Cash out', cells: periods.map((p) => fmtOrDash(p.cashFlow?.outSen)), strong: tab === 'out' },
    { id: 'net', label: 'Net', cells: periods.map((p) => fmtOrDash(p.cashFlow?.netSen)), strong: tab === 'net', tone: periods.map((p) => (p.cashFlow == null || p.cashFlow.netSen === 0 ? null : p.cashFlow.netSen > 0 ? 'good' : 'bad')) },
    { id: 'opening', label: 'Balance b/f', cells: periods.map((p) => fmtOrDash(p.cashFlow?.openingSen)) },
    { id: 'closing', label: 'Balance c/f', cells: periods.map((p) => fmtOrDash(p.cashFlow?.closingSen)) },
    ...forecastRows,
  ];
  return (
    <CardShell title="Cash Flow" how={CASH_HOW} controls={<><Tabs options={CASH_TABS} value={tab} onChange={setTab} /><button type="button" style={resetBtn} onClick={() => setDetail((d) => !d)}>{detail ? 'Summary' : 'Detail'}</button></>}>
      <PeriodChart periods={periods} bars={bars} lines={lines} ariaLabel={`Cash ${tab} per period`} />
      <FiguresTable periods={periods} rows={rows} ariaLabel="Cash flow figures" />
      {detail && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 'var(--space-3)' }}>
            <span style={soft}>Forecast from</span>
            <Tabs options={CASH_SOURCES} value={source} onChange={setSource} />
          </div>
          <SideBySideTable periods={periods} sources={DETAIL_SOURCES} rows={detailRows} spans={[]} ariaLabel="Cash flow by category, actual beside forecast" />
        </>
      )}
      {fq.isLoading && <div style={soft}>Loading the forecast…</div>}
      {fq.isError && !fq.data && <ReportMessage tone="error">The forecast was not read, so its two lines are missing. Press Refresh to read it again. Reason: {errText(fq.error)}</ReportMessage>}
    </CardShell>
  );
};


const BALANCE_HOW = [
  '(F) and pale bars: a month ahead, from the Forecast Balance Sheet.',
  'A month that has happened also shows its forecast; "vs forecast" is actual less forecast.',
  'A month marked * is set against its month-end forecast, so the gap closes as the month goes on.',
  "A past month's forecast is worked out from the month-end before it and that month's Forecast P&L. A month without a Forecast P&L has none.",
];
const BalanceSheetCard = ({ periods }: { periods: DashboardPeriod[] }) => {
  const sheetOf = (p: DashboardPeriod) => p.balanceSheet ?? p.forecastBalanceSheet;
  const faded = periods.map((p) => p.balanceSheet == null && p.forecastBalanceSheet != null);
  const bars: ChartSeries[] = [
    { key: 'assets', label: 'Assets', color: PETROL, values: periods.map((p) => sheetOf(p)?.assetsSen ?? null), faded },
    { key: 'liabilities', label: 'Liabilities', color: OUT, values: periods.map((p) => sheetOf(p)?.liabilitiesSen ?? null), faded },
  ];
  const lines: ChartLine[] = [{ key: 'debt-to-asset', label: 'Debt / assets %', color: RED, axis: 'right', values: periods.map((p) => sheetOf(p)?.debtToAssetPct ?? null) }];
  const beside = (p: DashboardPeriod) => (p.balanceSheet != null ? p.forecastBalanceSheet : null);
  const besideAny = periods.some((p) => beside(p) != null);
  const rows: TableRow[] = [
    { id: 'assets', label: 'Total assets', cells: periods.map((p) => fmtOrDash(sheetOf(p)?.assetsSen)), strong: true },
    { id: 'liabilities', label: 'Total liabilities', cells: periods.map((p) => fmtOrDash(sheetOf(p)?.liabilitiesSen)), strong: true },
    { id: 'equity', label: 'Equity incl. current earnings', cells: periods.map((p) => { const b = sheetOf(p); return b ? fmtSenPlain(b.equitySen + b.earningsSen) : '—'; }) },
    { id: 'current-assets', label: 'Current assets', cells: periods.map((p) => fmtOrDash(sheetOf(p)?.currentAssetsSen)) },
    { id: 'current-liabilities', label: 'Current liabilities', cells: periods.map((p) => fmtOrDash(sheetOf(p)?.currentLiabilitiesSen)) },
    { id: 'inventory', label: 'Stock at the end of the period', cells: periods.map((p) => fmtOrDash(sheetOf(p)?.inventorySen)) },
    { id: 'debt-to-asset', label: 'Debt as % of assets', cells: periods.map((p) => fmtPct(sheetOf(p)?.debtToAssetPct)) },
    { id: 'check', label: 'Self-check (must be 0.00)', cells: periods.map((p) => fmtOrDash(sheetOf(p)?.checkSen)), tone: periods.map((p) => { const b = sheetOf(p); return b == null || b.checkSen === 0 ? null : 'bad'; }) },
    ...(besideAny ? [
      { id: 'fc-assets', label: 'Forecast total assets', cells: periods.map((p) => fmtOrDash(beside(p)?.assetsSen)) },
      { id: 'fc-liabilities', label: 'Forecast total liabilities', cells: periods.map((p) => fmtOrDash(beside(p)?.liabilitiesSen)) },
      { id: 'fc-debt-to-asset', label: 'Forecast debt as % of assets', cells: periods.map((p) => fmtPct(beside(p)?.debtToAssetPct)) },
      { id: 'vs-assets', label: 'vs forecast (assets)', cells: periods.map((p) => fmtOrDash(gapOf(p.balanceSheet?.assetsSen ?? null, beside(p)?.assetsSen ?? null))) },
      { id: 'vs-liabilities', label: 'vs forecast (liabilities)', cells: periods.map((p) => fmtOrDash(gapOf(p.balanceSheet?.liabilitiesSen ?? null, beside(p)?.liabilitiesSen ?? null))) },
    ] : []),
  ];
  return (
    <CardShell title="Balance Sheet" how={BALANCE_HOW}>
      <PeriodChart periods={periods} bars={bars} lines={lines} ariaLabel="Assets and liabilities, debt-to-asset % on the right axis" />
      <FiguresTable periods={periods} rows={rows} ariaLabel="Balance sheet figures" />
    </CardShell>
  );
};


type RatioDef = { key: string; label: string; unit: 'pct' | 'ratio'; pick: (r: Ratios) => number | null };
const RATIOS: RatioDef[] = [
  { key: 'gross-margin', label: 'Gross Margin', unit: 'pct', pick: (r) => r.grossMarginPct },
  { key: 'net-margin', label: 'Net Margin', unit: 'pct', pick: (r) => r.netMarginPct },
  { key: 'current', label: 'Current Ratio', unit: 'ratio', pick: (r) => r.currentRatio },
  { key: 'quick', label: 'Quick Ratio', unit: 'ratio', pick: (r) => r.quickRatio },
  { key: 'roe', label: 'ROE', unit: 'pct', pick: (r) => r.roePct },
  { key: 'roa', label: 'ROA', unit: 'pct', pick: (r) => r.roaPct },
];

const RATIO_HOW = [
  'Gross and net margin: profit as % of the period’s revenue.',
  'Current ratio: what the company can turn into cash within a year for each RM 1 it must pay within a year. Quick ratio: the same without stock.',
  'ROE and ROA: the period’s net profit as % of the owners’ money, and of everything the company owns. One period only, not a full year’s rate.',
  'The dashed line is the same ratio in the forecast.',
];
const RatiosCard = ({ periods }: { periods: DashboardPeriod[] }) => {
  const [key, setKey] = useState('gross-margin');
  const def = RATIOS.find((r) => r.key === key) ?? RATIOS[0]!;
  const fmt = (v: number | null | undefined): string => (def.unit === 'pct' ? fmtPct(v) : fmtRatio(v));
  const values = periods.map((p) => def.pick(p.ratios));
  const forecast = periods.map((p) => (p.forecastRatios ? def.pick(p.forecastRatios) : null));
  const gap = periods.map((_, i) => gapOf(values[i] ?? null, forecast[i] ?? null));
  const lines: ChartLine[] = [
    { key: def.key, label: def.label, color: PETROL, values },
    ...(forecast.some((v) => v != null) ? [{ key: `fc-${def.key}`, label: `Forecast ${def.label.toLowerCase()}`, color: RED, dashed: true, values: forecast }] : []),
  ];
  const rows: TableRow[] = [
    { id: def.key, label: def.label, cells: values.map(fmt), strong: true },
    { id: `fc-${def.key}`, label: 'Forecast', cells: forecast.map(fmt) },
    { id: `vs-${def.key}`, label: def.unit === 'pct' ? 'vs forecast (points)' : 'vs forecast', cells: gap.map((v) => (v == null ? '—' : def.unit === 'pct' ? v.toFixed(1) : v.toFixed(2))) },
  ];
  return (
    <CardShell title="Financial Ratios" how={RATIO_HOW} controls={<Tabs options={RATIOS} value={key} onChange={setKey} />}>
      <PeriodChart periods={periods} bars={[]} lines={lines} unit={def.unit} ariaLabel={`${def.label} per period`} />
      <FiguresTable periods={periods} rows={rows} ariaLabel="Ratio figures" />
    </CardShell>
  );
};


const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** In the Finance report shell (batch 6 §4.3), under Reports › Plan. */
export const FinanceDashboard = () => (
  <ReportShell report="dashboard">
    <DashboardBody />
  </ReportShell>
);

const SUBTITLE = 'What really happened (green) against the forecast (red dashed line).';

/** The newest finished period with figures, else the newest with any, else the first. */
export const openingPeriod = (periods: DashboardPeriod[]): number => {
  const last = (is: (p: DashboardPeriod) => boolean): number => periods.reduce((found, p, i) => (is(p) ? i : found), -1);
  const finished = last((p) => p.actual != null && !p.partial);
  return finished >= 0 ? finished : Math.max(last((p) => p.actual != null), 0);
};

const ResultTiles = ({ periods, at }: { periods: DashboardPeriod[]; at: number }) => {
  const p = periods[at]!;
  const before = at > 0 ? periods[at - 1]! : null;
  const now = p.actual ?? p.forecast;
  if (!now) return <ReportMessage>No figures for this period.</ReportMessage>;
  const against = (key: 'salesSen' | 'grossProfitSen' | 'netProfitSen'): string => {
    const target = p.actual && p.forecast ? p.forecast[key] : null;
    if (target != null) {
      const gap = now[key] - target;
      return gap === 0 ? 'on forecast' : `RM ${fmtSenPlain(Math.abs(gap))} ${gap > 0 ? 'above' : 'below'} forecast`;
    }
    const then = p.actual && before?.actual ? before.actual[key] : null;
    const change = then ? Math.round(((now[key] - then) / Math.abs(then)) * 1000) / 10 : null;
    return change == null ? '' : `${Math.abs(change).toFixed(1)}% ${change < 0 ? 'less' : 'more'} than ${periodName(before!)}`;
  };
  const base = pctBaseOf(now);
  const share = (sen: number): string => (base === 0 ? '' : `${fmtPct(pct1(sen, base))} of revenue`);
  const lines = (...said: string[]) => said.filter(Boolean).map((line) => <span key={line} style={{ display: 'block' }}>{line}</span>);
  const tiles: ReportTile[] = [
    { key: 'revenue', label: 'Revenue', value: `RM ${fmtSenPlain(now.salesSen)}`, sub: lines(against('salesSen')) },
    { key: 'gross', label: 'Gross profit', value: `RM ${fmtSenPlain(now.grossProfitSen)}`, sub: lines(share(now.grossProfitSen), against('grossProfitSen')) },
    { key: 'net', label: now.netProfitSen < 0 ? 'Net loss' : 'Net profit', value: `RM ${fmtSenPlain(now.netProfitSen)}`, tone: now.netProfitSen < 0 ? 'late' : now.netProfitSen > 0 ? 'good' : 'plain', sub: lines(share(now.netProfitSen), against('netProfitSen')) },
  ];
  if (p.cashFlow) tiles.push({ key: 'cash', label: 'Cash and bank at the end', value: `RM ${fmtSenPlain(p.cashFlow.closingSen)}`, tone: p.cashFlow.closingSen < 0 ? 'late' : 'plain', sub: lines(p.cashFlow.netSen === 0 ? 'the same as at the start' : `RM ${fmtSenPlain(Math.abs(p.cashFlow.netSen))} ${p.cashFlow.netSen < 0 ? 'less' : 'more'} than at the start`) });
  return <ReportTiles label={`Result of ${periodName(p)}`} tiles={tiles} />;
};

function DashboardBody() {
  const small = useSmallViewport();
  const [granularity, setGranularity] = useState<Granularity>('month');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const ranged = MONTH_RE.test(from) && MONTH_RE.test(to) && from <= to;
  const q = useFinanceDashboard({ granularity, from: ranged ? from : null, to: ranged ? to : null });
  useOnNewDay(useToday(), () => void q.refetch());
  const periods = useMemo(() => q.data?.periods ?? [], [q.data]);
  const currentMonth = (q.data?.today ?? '').slice(0, 7);
  const pastMonths = useMemo(() => (granularity === 'month' ? periods.filter((p) => p.actual != null && p.key < currentMonth).map((p) => p.key) : []), [granularity, periods, currentMonth]);
  const past = useDashboardForecastMonths(pastMonths);
  const pastBy = new Map(past.flatMap((r) => (r.data ? [[r.data.month, r.data] as const] : [])));
  const withPast = periods.map((p) => {
    const f = pastBy.get(p.key);
    return f ? { ...p, forecastBalanceSheet: f.balanceSheet, forecastRatios: f.ratios ?? p.forecastRatios } : p;
  });
  const provisional = periods.filter((p) => p.actual != null && p.stock.closingProvisional).map(periodName);
  const chosen = periods.findIndex((p) => p.key === picked);
  const at = chosen >= 0 ? chosen : openingPeriod(periods);
  const one = useMemo(() => (small ? { at, pick: (i: number) => setPicked(periods[i]?.key ?? null) } : null), [small, at, periods]);
  useReportSubtitle(SUBTITLE);

  const range = (
    <>
      <ReportTool label="From">
        <input type="month" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From month" style={small ? phoneInput : input} />
      </ReportTool>
      <ReportTool label="To">
        <input type="month" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To month" style={small ? phoneInput : input} />
      </ReportTool>
      <button type="button" style={{ ...resetBtn, height: small ? 44 : 30, opacity: !from && !to ? 0.55 : 1 }} onClick={() => { setFrom(''); setTo(''); }} disabled={!from && !to}>Reset</button>
    </>
  );
  return (
    <>
      <ReportToolbar>
        <Tabs options={[{ key: 'month', label: 'Monthly' }, { key: 'quarter', label: 'Quarterly' }]} value={granularity} onChange={(k) => { setGranularity(k as Granularity); setPicked(null); }} />
        {range}
      </ReportToolbar>
      {q.isFetching && <span style={soft}>Loading…</span>}
      {q.isError && <ReportMessage tone="error">{errText(q.error)}</ReportMessage>}
      {!q.isError && q.data && periods.length === 0 && <ReportMessage>Nothing to show for these months.</ReportMessage>}
      {q.data && periods.length > 0 && (
        <OnePeriod.Provider value={one}>
          <section aria-label="Result" style={{ display: 'grid', gap: 10 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontSize: 15, fontWeight: 600, color: 'var(--fin-ink)' }}>Result of</span>
              <select value={periods[at]!.key} onChange={(e) => setPicked(e.target.value)} style={{ ...(small ? phoneInput : input), flex: small ? 1 : undefined, minWidth: 150 }}>
                {[...periods].reverse().map((p) => <option key={p.key} value={p.key}>{periodName(p)}{p.actual == null ? ' (forecast)' : p.partial ? ' (so far)' : ''}</option>)}
              </select>
            </label>
            <ResultTiles periods={periods} at={at} />
          </section>
          <NotFinal periods={periods} provisional={provisional} />
          <IncomeStatementCard periods={periods} />
          <PerformanceCard periods={periods} groups={q.data.groups.compare} />
          <CostStructureCard periods={periods} groups={q.data.groups.costStructure} />
          <CashFlowCard periods={periods} />
          <BalanceSheetCard periods={withPast} />
          <RatiosCard periods={withPast} />
        </OnePeriod.Provider>
      )}
    </>
  );
}

const NotFinal = ({ periods, provisional }: { periods: DashboardPeriod[]; provisional: string[] }) => {
  const [open, setOpen] = useState(false);
  const running = periods.some((p) => p.partial && p.actual != null);
  if (!running && provisional.length === 0) return null;
  return (
    <div style={{ ...soft, fontSize: 13 }}>
      {running && <span>* not finished yet, so a small figure is not a fall. </span>}
      {provisional.length > 0 && (
        <>
          <span>Stock is not closed for {provisional.length === 1 ? provisional[0] : `${provisional.length} periods`}: cost and profit can still change. </span>
          {provisional.length > 1 && <button type="button" aria-expanded={open} onClick={() => setOpen((x) => !x)} style={{ minHeight: 32, padding: 0, border: 0, background: 'none', font: 'inherit', fontWeight: 600, color: 'var(--fin-petrol)', cursor: 'pointer' }}>{open ? 'Hide' : 'Which?'}</button>}
          {open && <span style={{ display: 'block' }}>{provisional.join(', ')}</span>}
        </>
      )}
    </div>
  );
};
