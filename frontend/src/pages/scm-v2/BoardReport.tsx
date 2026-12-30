import { useSearchParams } from 'react-router-dom';
import { Printer } from 'lucide-react';
import { monthLabel } from '../../vendor/scm/lib/report-monthly';
import { todayMyt } from '../../vendor/scm/lib/dates';
import { ReportShell } from './reports/ReportShell';
import { ReportHeaderActions, ReportTool, ReportToolbar, useReportSubtitle } from './reports/reportParts';
import { boardMonth, finishedMonths } from './board-report/boardReportModel';
import { boardProgress, useBoardSources, useReadAgain } from './board-report/boardReportSources';
import { BalancePage, CashPage, CoverPage, OwedPage, ProfitPage, TrendPage } from './board-report/BoardMoneyPages';
import { OperationsPage, SalesPage } from './board-report/BoardWorkPages';
import css from './board-report/BoardReport.module.css';

const PAGES = [CoverPage, ProfitPage, TrendPage, BalancePage, CashPage, SalesPage, OwedPage, OperationsPage];
const SHEETS = 'board-report-sheets';
const SHEET_RULE = `@page { size: A4 portrait; margin: 0; }
@media print {
  html, body, body *:has(#${SHEETS}) { display: block !important; position: static !important; width: auto !important; height: auto !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important; overflow: visible !important; }
  body *:not(:has(#${SHEETS})):not(#${SHEETS}):not(#${SHEETS} *) { display: none !important; }
  #${SHEETS} { position: static !important; }
}`;

/** The Board report, modelled on Hookka's monthly one: one finished month in eight A4 pages, every
 *  figure from the report that already shows it. */
export function BoardReport() {
  return (
    <ReportShell report="board">
      <BoardBody />
    </ReportShell>
  );
}

function BoardBody() {
  const [params, setParams] = useSearchParams();
  const today = todayMyt();
  const month = boardMonth(params.get('month'), today);
  const s = useBoardSources(month);
  const readAgain = useReadAgain();
  const progress = boardProgress(s);
  const reading = progress.settled < progress.of;
  useReportSubtitle(`${monthLabel(month)}, one month in ${PAGES.length} pages`);
  const pick = (next: string) => setParams((p) => { p.set('month', next); return p; }, { replace: true });
  const company = s.company.state === 'ready' ? s.company.data.name : s.company.state === 'failed' ? 'Company name not read' : 'Reading the company…';
  const info = { company, month: monthLabel(month), of: PAGES.length };

  return (
    <>
      <ReportHeaderActions>
        <button type="button" className={css.button} disabled={reading} title={reading ? 'Ready when every figure has been read' : undefined} onClick={() => window.print()}>
          <Printer size={14} strokeWidth={1.75} aria-hidden />Download PDF
        </button>
      </ReportHeaderActions>
      <ReportToolbar>
        <div className={css.tools}>
          <ReportTool label="Month">
            <select className={css.month} aria-label="Month" value={month} onChange={(e) => pick(e.target.value)}>
              {finishedMonths(today).map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
          </ReportTool>
          <span className={css.progress} role="status">
            {reading ? `Reading ${progress.settled + 1} of ${progress.of}…` : progress.failed > 0 ? `${progress.failed} of ${progress.of} could not be read` : 'Every figure read'}
          </span>
          {!reading && progress.failed > 0 && <button type="button" className={css.button} onClick={readAgain}>Read them again</button>}
        </div>
      </ReportToolbar>
      <style>{SHEET_RULE}</style>
      <div id={SHEETS} className={`print-area ${css.report}`}>
        {PAGES.map((Page) => <Page key={Page.name} s={s} month={month} info={info} />)}
      </div>
    </>
  );
}
