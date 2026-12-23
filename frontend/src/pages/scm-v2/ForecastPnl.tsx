import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ReportShell } from './reports/ReportShell';
import { useLeaveGuard } from '../../hooks/useLeaveGuard';
import { getActiveCompanyId } from '../../lib/activeCompany';
import { useForecast, useForecastActualDepartments } from '../../vendor/scm/lib/forecast-queries';
import { NO_PURCHASES } from '../../vendor/shared/forecast-pnl';
import { useBooksToast } from './books/BooksToast';
import { ReportMessage, Segmented } from './reports/reportParts';
import { ForecastActual } from './ForecastActual';
import { ForecastPerformance } from './ForecastPerformance';
import { forecastBlocks, type ForecastBlock } from './forecastRows';
import { useForecastTools, useUnread } from './ForecastTools';
import { useForecastGrid } from './useForecastGrid';
import f from './reports/Forecast.module.css';

/** In the Finance report shell (batch 6 §4.3), under Reports › Plan. The address names the view: `fbasis=performance`, else
 *  Actual; Performance only for a company that sells at fairs. */
export const ForecastPnl = () => (
  <ReportShell report="forecast">
    <ForecastViews />
  </ReportShell>
);

type ForecastBasis = 'actual' | 'performance';
const basisOf = (params: URLSearchParams, sellsAtFairs: boolean): ForecastBasis =>
  (sellsAtFairs && params.get('fbasis') === 'performance' ? 'performance' : 'actual');
const BASIS_OPTIONS: ReadonlyArray<{ value: ForecastBasis; label: string }> = [
  { value: 'actual', label: 'Actual' },
  { value: 'performance', label: 'Performance' },
];
const BASIS_HINT: Record<ForecastBasis, string> = {
  actual: 'Worked out from the orders and the last 3 months; a figure Finance types wins. By department.',
  performance: "The fairs' forecasts, with Finance's other lines, else their 3-month average. By department.",
};

function ForecastViews() {
  const q = useForecast(true);
  const toast = useBooksToast();
  const [params, setParams] = useSearchParams();
  const tools = useForecastTools();
  const grid = useForecastGrid(q.data);
  const unread = useUnread(toast.say);
  useLeaveGuard(grid.dirty || Object.keys(unread.unread).length > 0, null);
  const sellsAtFairs = q.data?.sellsAtFairs === true;
  const basis = basisOf(params, sellsAtFairs);
  const split = useForecastActualDepartments(basis === 'actual' && (q.data !== undefined || params.get('fbasis') !== 'performance'));
  const setBasis = (b: ForecastBasis) => setParams((cur) => {
    const next = new URLSearchParams(cur);
    if (b === 'performance') next.set('fbasis', 'performance'); else next.delete('fbasis');
    return next;
  }, { replace: true });
  const companyId = getActiveCompanyId();
  const accounts = useMemo(() => q.data?.accounts ?? [], [q.data]);
  const blocks = useMemo<ForecastBlock[]>(() => forecastBlocks(accounts, q.data?.layout.blocks ?? {}, companyId), [accounts, q.data, companyId]);

  if (q.isError) return <ReportMessage tone="error">{q.error instanceof Error && q.error.message ? q.error.message : 'The forecast could not be read.'}</ReportMessage>;
  const typed = grid.draft;
  if (!typed || !q.data) return <ReportMessage>Loading…</ReportMessage>;
  return (
    <>
      {sellsAtFairs && (
        <div className={f.bar} role="toolbar" aria-label="Forecast view">
          <span className={f.barLabel}>Forecast</span>
          <Segmented label="Forecast view" value={basis} onChange={setBasis} options={BASIS_OPTIONS} />
          <span className={f.hint}>{BASIS_HINT[basis]}</span>
        </div>
      )}
      {toast.node}
      {basis === 'performance'
        ? <ForecastPerformance grid={typed.grid} sup={typed.sup} departments={typed.departments} accounts={accounts} purchases={q.data.purchases ?? NO_PURCHASES} blocks={blocks} tools={tools} unread={unread} say={toast.say} />
        : <ForecastActual read={q.data} typed={typed} grid={grid} blocks={blocks} split={split} tools={tools} unread={unread} say={toast.say} />}
    </>
  );
}
