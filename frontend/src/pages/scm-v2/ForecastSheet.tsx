// ----------------------------------------------------------------------------
// ForecastSheet — how either view of the Forecast P&L stands on the page, the
// Department P&L › Actual's way (owner 2026-12-21: 「总之就是actual PNL 有的function
// forecast actual ， forecast performance 都要有」): the tools; the view's own bar; a
// department's totals and the rates it is charged at, or All departments' chart by
// month; the table, its lines and groups dragged by their names to where they should
// stand; Layout, Excel, PDF and Print of it as it stands on the screen.
// ----------------------------------------------------------------------------

import { useState, type ReactNode } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { useIsMobile } from '../../mobile/useIsMobile';
import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import type { ForecastDepartments } from '../../vendor/shared/forecast-pnl';
import { folderOpen } from '../../vendor/scm/lib/report-layout';
import type { ReportSheet } from '../../vendor/scm/lib/report-sheet';
import { ReportLayoutEditor } from './ReportLayoutEditor';
import { DragRows, NOT_LAID } from './reports/DragRows';
import { FinanceGrid, GRID_PHONE_WIDTH, gridNameAt, type GridColumn, type GridRow } from './reports/FinanceGrid';
import { laidRows } from './reports/layoutDrop';
import { MonthBars, PNL_SERIES, pnlBars } from './reports/ReportBarChart';
import { ReportExports, ReportHeaderActions, ReportMessage, ReportTiles, useReportSubtitle } from './reports/reportParts';
import { levelWord } from './reports/statementTools';
import { gridRows, withGrips } from './reports/tableRows';
import { ACROSS_BLOCKS, dragHint, type LayoutMoves, type TableDrag } from './reports/useLayoutMoves';
import { ForecastToolbar, type ForecastDepartment, type ForecastTools } from './ForecastTools';
import { othersHold, type LeftOut } from './departmentPnlPage';
import { datesOf, departmentTiles, rateText, spanText } from './departmentPnlParts';
import { ALL_DEPARTMENTS } from './forecastPerformanceView';
import type { PrintedMonth } from './forecastPrinted';
import { rowPlaces, type ForecastBlock } from './forecastRows';
import { levelsOf, sellsIn, type MonthViews } from './forecastTable';
import { gridSheet } from './logisticsColumns';

const NAME_WIDTH = 380;
const DRAGGED = {
  report: 'pnl', chart: null, shownBy: 'the Department P&L',
  hint: dragHint(ACROSS_BLOCKS, 'every company and the Department P&L', 'New groups, names and what each company shows are under Layout, on All departments.'),
} as const;

function ratesSay(dept: string, split: Pick<ForecastDepartments, 'columns' | 'between'>): string[] {
  const nameOf = (key: string): string => split.columns.find((c) => c.key === key)?.label ?? key;
  const rates = split.between.filter((b) => b.bp !== null && b.bp !== 0 && (b.payee === dept || b.payer === dept));
  if (rates.length === 0) return [];
  const says = (id: string): string => {
    const of = rates.filter((b) => b.id === id);
    const { bp, payee } = of[0]!;
    return payee === dept
      ? `Paid ${rateText(bp ?? 0)}% of the sales excluding service by ${of.map((b) => nameOf(b.payer)).join(', ')}.`
      : `Pays ${nameOf(payee)} ${rateText(bp ?? 0)}% of the sales excluding service.`;
  };
  return [...[...new Set(rates.map((b) => b.id))].map(says), 'The rates are Actual’s too: change them on the Department P&L, under Settings on G&A or Operation, or in the Logistics cost report.'];
}

function Chart({ months, views, tools }: { months: readonly string[]; views: MonthViews; tools: ForecastTools }) {
  const picked = tools.from !== '' || tools.to !== '';
  const inRange = (m: string): boolean => picked && (tools.from === '' || m >= tools.from.slice(0, 7)) && (tools.to === '' || m <= tools.to.slice(0, 7));
  return (
    <MonthBars
      title="Revenue, cost and expenses"
      span={spanText(months)}
      series={PNL_SERIES}
      months={months.map((m) => {
        const v = views[m];
        return {
          month: `${m}-01`,
          ...(v ? pnlBars({ ...v.totals, salesSen: v.totals.tradingIncomeSen }, v.soldSen) : { values: {}, bottom: [], under: null }),
        };
      })}
      loading={false}
      failed={false}
      shaded={(day) => inRange(day.slice(0, 7))}
      tagOf={(day) => (inRange(day.slice(0, 7)) ? 'In the months shown' : null)}
      onPick={(day) => { const { from, to } = datesOf([day.slice(0, 7)]); tools.setRange(from, to); }}
      note="Forecast. Under each month: net profit, RM thousand — red is a loss. Click a month to show it alone; All dates brings every month back."
    />
  );
}

const PROJECT_NUMBER = /^\d+$/;
const fileNameOf = (dept: string, label: string | null): string =>
  (label && PROJECT_NUMBER.test(dept) ? label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : dept);

type SheetProps = {
  title: string;
  view: string | null;
  words: string;
  fileBase: string;
  salesSub: string;
  tools: ForecastTools;
  arrange: LayoutMoves;
  department: ForecastDepartment & { selling: boolean; choices: ReadonlyArray<{ value: string; label: string }>; hint: string };
  every: readonly string[];
  months: readonly string[];
  views: MonthViews;
  columns: GridColumn[];
  blocks: readonly ForecastBlock[];
  rows: GridRow[];
  split: Pick<ForecastDepartments, 'columns' | 'between'> | null;
  leftOut: LeftOut | null;
  note: string;
  about: readonly string[];
  save: ReactNode;
  display: ReactNode;
  extra: ReactNode;
  bar: ReactNode;
  instead: ReactNode;
};

/** The sheet: `every` month of the forecast is what the chart draws, `months` the ones in the dates picked; `words` say what
 *  the figures are, `about` what there is to know of them, `blocks` where the layout has the rows, `instead` stands in place of
 *  the table while there is none; `save` in the header, `display` under Display, `extra` in the tools, `bar` under them;
 *  `selling`: the department shown pays the charges, none pays it; `leftOut`: what Others holds while it is not ticked. */
export function ForecastSheet({ title, view, words, fileBase, salesSub, tools, arrange, department, every, months, views, columns, blocks, rows, split, leftOut, note, about, save, display, extra, bar, instead }: SheetProps) {
  const { dept, label, names } = department;
  const [arranging, setArranging] = useState(false);
  const canArrange = useAuth().can('scm.payment_voucher.post');
  const phone = useIsMobile(GRID_PHONE_WIDTH);
  const all = dept === ALL_DEPARTMENTS;
  const ready = !instead && months.length > 0;
  const named = names ? `${title} · ${names}` : title;
  const span = months.length > 0 ? spanText(months) : null;
  const depth = ready ? levelsOf(rows) : 0;
  const level = depth > 1 ? levelWord(tools.level) : '';
  useReportSubtitle(span ? `${span} · ${months.length} ${months.length === 1 ? 'month' : 'months'} · ${words}${names ? ` · ${names}` : ''}${level}` : 'No month yet');

  const sheet = (): ReportSheet | null => {
    if (!ready || !span) return null;
    const made = gridSheet({ title: named, subtitle: `${span} · ${words}${level}`, period: span, nameLabel: 'Account', columns, rows, showPct: tools.showPct, fold: tools.fold });
    const without = leftOut ? [{ label: 'Not in these figures', value: `Others: ${othersHold(leftOut)}` }] : [];
    return { ...made, meta: [...made.meta, ...(view ? [{ label: 'View', value: view }] : []), { label: 'Department', value: names ?? 'All departments' }, ...without], notes: [note] };
  };
  const sum = (sen: (v: PrintedMonth) => number): number => months.reduce((x, m) => { const v = views[m]; return v ? x + sen(v) : x; }, 0);
  const tiles = !all && split && label ? departmentTiles({
    name: label, hasSales: sellsIn(months.map((m) => views[m])), paidByOthers: !department.selling, salesSub, baseSub: "forecast, the charges' base",
    salesSen: sum((v) => v.soldSen), grossSen: sum((v) => v.totals.grossProfitSen), baseSen: sum((v) => v.baseSen),
    expensesSen: sum((v) => v.totals.expensesSen), betweenSen: sum((v) => v.totals.betweenSen), netSen: sum((v) => v.totals.netProfitSen),
  }) : null;

  const drag: TableDrag | null = canArrange && !phone && !arranging ? { ...DRAGGED, moves: arrange } : null;
  const places = rowPlaces(blocks);
  const laid = drag ? laidRows('pnl', gridRows(rows, (id) => places.get(id) ?? null), arrange.layout, null) : NOT_LAID;
  const laidOut = [fileBase, tools.mode, tools.showPct ? 1 : 0, ...(columns.some((c) => c.over) ? ['showrooms'] : [])].join('|');
  const table = ready && (
    <FinanceGrid layoutKey={laidOut} nameColumn={{ label: 'Account', width: Math.min(NAME_WIDTH, Math.round(window.innerWidth * 0.45)) }}
      columns={columns} rows={withGrips(rows, laid)} fold={tools.fold} showPct={tools.showPct} title={named} subtitle={`${span} · ${words}${level}`}
      ariaLabel={`Forecast P&L, ${view ?? 'Actual'}${names ? `, ${names}` : ''}`} drillKey={`${names ?? dept}|${months.join()}|${tools.mode}`} foot={<>{drag && <span>{drag.hint}</span>}<span>{note}</span></>} />
  );

  return (
    <>
      <ReportHeaderActions>
        {save}
        <ReportExports sheet={sheet} fileBase={`${fileBase}${span ? `-${months[0]}-to-${months.at(-1)}` : ''}${all ? '' : `-${fileNameOf(dept, label)}`}`} onLayout={canArrange && all ? () => setArranging((on) => !on) : undefined} layoutOn={arranging} />
      </ReportHeaderActions>
      {every.length > 0 ? (
        <ForecastToolbar tools={tools} depth={depth} department={department} display={display}
          about={[...about, department.hint, ...(all || !split ? [] : ratesSay(dept, split))].filter(Boolean)}>{extra}</ForecastToolbar>
      ) : extra}
      {arranging && <ReportLayoutEditor report="pnl" onClose={() => setArranging(false)} />}
      {bar}
      {instead}
      {!instead && every.length > 0 && months.length === 0 && <ReportMessage>The forecast has no month in these dates: pick others, or All dates.</ReportMessage>}
      {ready && all && every.length > 1 && <Chart months={every} views={views} tools={tools} />}
      {ready && tiles && <ReportTiles tiles={tiles} label={`${label} totals`} />}
      {ready && leftOut && <ReportMessage>Others is not ticked: {othersHold(leftOut)} are not in these figures.</ReportMessage>}
      <DragRows drag={drag} laid={laid} open={(id, depth) => folderOpen({ id, depth }, tools.fold.level, tools.fold.open)} nameAt={gridNameAt}>{table}</DragRows>
    </>
  );
}
