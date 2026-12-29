import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ReportShell } from './reports/ReportShell';
import { useLeaveGuard } from '../../hooks/useLeaveGuard';
import { getActiveCompanyId } from '../../lib/activeCompany';
import { useForecast, useForecastActualDepartments } from '../../vendor/scm/lib/forecast-queries';
import { NO_PURCHASES } from '../../vendor/shared/forecast-pnl';
import { useBooksToast } from './books/BooksToast';
import { ReportMessage, Segmented } from './reports/reportParts';
import { useForecastLayout } from './reports/useLayoutMoves';
import { ForecastActual } from './ForecastActual';
import { ForecastPerformance } from './ForecastPerformance';
import { ForecastPlaces } from './ForecastPlaces';
import { performanceOn, type PerformanceOn } from './forecastPerformanceView';
import { forecastBlocks, type ForecastBlock, type ForecastFigure } from './forecastRows';
import { useForecastTools, useUnread } from './ForecastTools';
import { useForecastGrid } from './useForecastGrid';
import f from './reports/Forecast.module.css';

/** In the Finance report shell (batch 6 §4.3), under Reports › Plan. The address names the view: `fbasis=performance`, else
 *  Actual; Performance only for a company that sells at fairs, on their forecasts, or in its showrooms, place by place. */
export const ForecastPnl = () => (
  <ReportShell report="forecast">
    <ForecastViews />
  </ReportShell>
);

type ForecastBasis = 'actual' | 'performance';
const basisOf = (params: URLSearchParams, hasPerformance: boolean): ForecastBasis =>
  (hasPerformance && params.get('fbasis') === 'performance' ? 'performance' : 'actual');
const BASIS_OPTIONS: ReadonlyArray<{ value: ForecastBasis; label: string }> = [
  { value: 'actual', label: 'Actual' },
  { value: 'performance', label: 'Performance' },
];
const ACTUAL_HINT = 'Worked out from the orders and the last 3 months; a figure Finance types wins. By department.';
const PERFORMANCE_HINT: Record<PerformanceOn, string> = {
  fairs: "The fairs' forecasts, with Finance's other lines, else their 3-month average. By department.",
  places: "The sales typed for each showroom and Exhibition, with Finance's other lines; what is not typed is at its 3-month average. By department.",
};

function ForecastViews() {
  const q = useForecast(true);
  const toast = useBooksToast();
  const [params, setParams] = useSearchParams();
  const tools = useForecastTools();
  const grid = useForecastGrid(q.data);
  const unread = useUnread(toast.say);
  const arrange = useForecastLayout(q.data?.layout);
  useLeaveGuard(grid.dirty || Object.keys(unread.unread).length > 0, null);
  const performance = q.data ? performanceOn(q.data) : null;
  const basis = basisOf(params, performance !== null);
  const split = useForecastActualDepartments(basis === 'actual' && (q.data !== undefined || params.get('fbasis') !== 'performance'));
  const setBasis = (b: ForecastBasis) => setParams((cur) => {
    const next = new URLSearchParams(cur);
    if (b === 'performance') next.set('fbasis', 'performance'); else next.delete('fbasis');
    return next;
  }, { replace: true });
  const companyId = getActiveCompanyId();
  const accounts = useMemo(() => q.data?.accounts ?? [], [q.data]);
  const { layout } = arrange;
  const blocksWith = useCallback((figures: readonly ForecastFigure[]): ForecastBlock[] => forecastBlocks(accounts, figures, layout.blocks, companyId), [accounts, layout, companyId]);
  const blocks = useMemo(() => blocksWith([]), [blocksWith]);

  if (q.isError) return <ReportMessage tone="error">{q.error instanceof Error && q.error.message ? q.error.message : 'The forecast could not be read.'}</ReportMessage>;
  const typed = grid.draft;
  if (!typed || !q.data) return <ReportMessage>Loading…</ReportMessage>;
  const Performance = performance === 'places' ? ForecastPlaces : ForecastPerformance;
  const profile = q.data.auto?.ok === true ? q.data.auto.inputs.profile : null;
  return (
    <>
      {performance && (
        <div className={f.bar} role="toolbar" aria-label="Forecast view">
          <span className={f.barLabel}>Forecast</span>
          <Segmented label="Forecast view" value={basis} onChange={setBasis} options={BASIS_OPTIONS} />
          <span className={f.hint}>{basis === 'actual' ? ACTUAL_HINT : PERFORMANCE_HINT[performance]}</span>
        </div>
      )}
      {toast.node}
      {basis === 'performance'
        ? <Performance actual={typed} accounts={accounts} purchases={q.data.purchases ?? NO_PURCHASES} profile={profile} blocksWith={blocksWith} arrange={arrange} tools={tools} unread={unread} say={toast.say} />
        : <ForecastActual read={q.data} typed={typed} grid={grid} blocks={blocks} arrange={arrange} split={split} tools={tools} unread={unread} say={toast.say} />}
    </>
  );
}
