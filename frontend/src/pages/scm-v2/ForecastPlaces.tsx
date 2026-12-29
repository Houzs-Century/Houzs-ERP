// ----------------------------------------------------------------------------
// ForecastPlaces — the Forecast P&L's Performance view of a company that sells in
// its showrooms (owner 2026-12-28: 「performance 的反而是根据showroom我预计的sales来填，
// actual forecast应该是根据我houzs的actual forecast算法一样去填」, 「performance 要by each
// showroom + exhibition， 每个地方的sales 不一样，each showroom 类似each event」): its rows
// are the P&L's own accounts, each place among the departments, All departments
// the lot added up. Every month of the year from this one on.
//
// The sales are typed for a place, product by product: on its own page, or under
// the product's line on All departments, where every place that sells stands open.
// A place with any typed in a month sells what is typed alone, any other its
// 3-month average.
// Any other line is typed as on the fairs' Performance view (ForecastPerformance.tsx),
// for one column or for the company, and saved as each box is left. What a month
// comes to is vendor/shared/forecast-places.ts, what each figure says
// forecastPlacesView.ts. Actual's new orders are the sales typed here
// (vendor/shared/forecast-auto.ts).
// ----------------------------------------------------------------------------
import { useMemo } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useReturnState } from '../../lib/returnState';
import { todayMyt } from '../../vendor/scm/lib/dates';
import { useForecastDepartments, useForecastTyped, useTypeForecast } from '../../vendor/scm/lib/forecast-queries';
import { placeSalesCodes, typedPlaces } from '../../vendor/shared/forecast-places';
import { LINE_ID, isSalesAccount, ownOf, typedOn, type ForecastAccount } from '../../vendor/shared/forecast-pnl';
import type { PerformanceProps } from './ForecastPerformance';
import { ForecastSheet } from './ForecastSheet';
import { SourcePanel, linesBehind, sourceRow, tableSources } from './ForecastSource';
import { useForecastDepartment } from './ForecastTools';
import { hasFigure, typedRow, useTypeOver, type TypedTable } from './ForecastTypedRow';
import { windowName } from './forecastActualView';
import { ALL_DEPARTMENTS, departmentChoices, departmentMonths, performanceRange, placeMonths, viewOf } from './forecastPerformanceView';
import { isAveraged, keptToTyped, mayType, pctOfWhat, placeHint, placeSays } from './forecastPlacesView';
import { printingOf, type PrintedLine, type PrintedMonth } from './forecastPrinted';
import { forecastColumns, forecastTableRows, monthsWithin } from './forecastTable';
import type { GridRow } from './reports/FinanceGrid';
import { ReportMessage } from './reports/reportParts';
import f from './reports/Forecast.module.css';

const WORDS = "the sales of each place and Finance's other lines";
const noteOf = (over: string): string =>
  `Performance: a showroom, or Exhibition, sells what is typed for it in the month, product by product; with nothing typed for it, its orders averaged over ${over}, in grey. `
  + '0 typed for Exhibition is a month with no fair. '
  + "The cost of goods follows each place's sales of the product. Every other line is Finance's as keyed on Actual, given out to the places, else its average over the same months. "
  + 'A figure typed here, in RM or as a %, stands in place of all that: for one place, or on All departments for the company; its box emptied, the figure under it is back. '
  + 'What names no place is under Others. '
  + "The sales here are Actual's new orders, so its sales and the Cash Flow follow them; no other line typed here leaves this view. "
  + 'Click a figure, or the i beside a box, for where it comes from. Nothing here posts to the books.';
const NONE: ReadonlySet<string> = new Set();
const reason = (e: unknown, otherwise: string): string => (e instanceof Error && e.message ? e.message : otherwise);

export function ForecastPlaces({ actual, accounts, purchases, blocksWith, arrange, tools, unread, say }: PerformanceProps) {
  const today = todayMyt().slice(0, 7);
  const dq = useForecastDepartments(true);
  const tq = useForecastTyped(true);
  const { typed, type } = useTypeForecast(tq.data?.months);
  const canType = useAuth().can('scm.payment_voucher.write');
  const [showEmpty, setShowEmpty] = useReturnState('showEmpty', false);
  const [closed, setClosed] = useReturnState<ReadonlySet<string>>('closed', NONE);
  const depts = dq.data?.departments ?? null;
  const places = depts?.places ?? null;
  const blocks = useMemo(() => blocksWith([]), [blocksWith]);
  const printing = useMemo(() => printingOf(blocks, null), [blocks]);
  const onType = useTypeOver(depts, typed, printing, type, say);
  const months = useMemo(() => {
    const keyed = [...new Set([...Object.keys(actual.grid), ...Object.keys(actual.departments)])].sort();
    return placeMonths([...keyed, ...Object.keys(typed ?? {})], today, performanceRange(keyed, today));
  }, [actual, typed, today]);
  const byMonth = useMemo(
    () => (depts?.places && typed ? departmentMonths(months, actual, accounts, purchases, [], NONE, depts, typed) : {}),
    [months, actual, accounts, purchases, depts, typed],
  );
  const choices = useMemo(() => departmentChoices(Object.values(byMonth), places?.sell ?? []), [byMonth, places]);
  const { dept, label: deptLabel, choose } = useForecastDepartment(choices);
  const all = dept === ALL_DEPARTMENTS;
  const views = useMemo<Record<string, PrintedMonth | undefined>>(
    () => Object.fromEntries(Object.entries(byMonth).map(([m, x]) => [m, printing.month(viewOf(x, dept))])),
    [byMonth, dept, printing],
  );
  const linesAt = useMemo(
    () => new Map(Object.entries(byMonth).map(([m, x]) => [
      m, new Map([[ALL_DEPARTMENTS, x.total] as const, ...x.departments.map((d) => [d.key, d] as const)].map(([key, own]) => [key, new Map(printing.lines(own).lines.map((l) => [l.code, l]))])),
    ])),
    [byMonth, printing],
  );
  const shown = useMemo(() => monthsWithin(months, tools.from, tools.to), [months, tools.from, tools.to]);

  if (dq.isError) return <ReportMessage tone="error">{reason(dq.error, "The last 3 months' P&L could not be read.")}</ReportMessage>;
  if (tq.isError) return <ReportMessage tone="error">{reason(tq.error, 'The typed figures could not be read.')}</ReportMessage>;
  if (dq.data && !places) return <ReportMessage>This company has no Showroom project yet, so its forecast has no Performance view.</ReportMessage>;
  if (!depts || !places || !typed) return <ReportMessage>Reading the last 3 months&apos; P&amp;L of each place…</ReportMessage>;

  const { columns, scopes } = forecastColumns({ months: shown, mode: tools.mode, showPct: tools.showPct, typing: canType, tools: () => null });
  const over = windowName(depts.months);
  const products = placeSalesCodes(places);
  const typedAt = new Map(months.map((m) => [m, typedPlaces(ownOf(typed, m), accounts)] as const));
  const lineOf = (m: string, on: string, code: string): PrintedLine | undefined => linesAt.get(m)?.get(on)?.get(code);
  const anyIn = (on: string, code: string): boolean => shown.some((m) => lineOf(m, on, code) !== undefined);
  const salesOf = (m: string): number => views[m]?.salesSen ?? 0;
  const soldAt = places.sell.includes(dept) ? dept : ALL_DEPARTMENTS;
  const baseOf = (a: ForecastAccount) => (m: string): number =>
    (a.basis && a.basis.length > 0 ? a.basis.reduce((s, code) => s + printing.sen(LINE_ID.account(code), lineOf(m, soldAt, code)?.amountSen ?? 0), 0) : salesOf(m));
  const cellsOn = (m: string, a: ForecastAccount) => typedOn(typed, m, LINE_ID.account(a.code));
  const saysOf = (m: string, on: string, a: ForecastAccount, line: PrintedLine, typing: boolean): string =>
    placeSays({
      line, account: a, on, cells: cellsOn(m, a), onActual: ownOf(ownOf(actual.departments, m), a.code) ?? {}, typedAt: typedAt.get(m) ?? NONE, auto: actual.autoFill[m] !== false,
      over, columns: depts.columns, canType: typing,
    });
  const sources = tableSources({
    basis: 'performance', dept, label: deptLabel, scopes, views, between: depts.between, averaged: `Its monthly average over ${over}.`, averagedOver: depts.months,
    teams: dq.data?.teams ?? [], lines: depts.lines,
  });

  const panel = (a: ForecastAccount, on: string): GridRow['detail'] => (key, close) => {
    const name = `${a.code} · ${a.name}`;
    const parts = (scopes.get(key) ?? []).flatMap((m) => {
      const from = on === ALL_DEPARTMENTS ? ownOf(byMonth, m)?.departments ?? [] : [{ key: on, label: null }];
      return from.flatMap((d) => { const line = lineOf(m, d.key, a.code); return line && hasFigure(line) ? [{ m, d, line }] : []; });
    });
    if (parts.length === 0) return null;
    const usual = parts.find(({ m, line }) => line.typed === null && isAveraged(line, cellsOn(m, a)));
    return (
      <SourcePanel title={name} sub={sources.sub(key)} onClose={close}
        ask={usual ? linesBehind({ basis: 'performance', dept: on, block: usual.line.block, home: usual.line.home, key: a.code, months: depts.months, places }) : null}
        rows={() => parts.map(({ m, d, line }) => sourceRow({ id: `${m}:${d.key}`, month: m, row: d.label, sen: line.amountSen, account: name, how: saysOf(m, d.key, a, line, false) }))} />
    );
  };
  const table: TypedTable = { scopes, shown, showPct: tools.showPct, printing, unread, onType };
  const rowAt = (a: ForecastAccount, on: string, name: string): Omit<GridRow, 'id' | 'label'> => typedRow(table, {
    id: LINE_ID.account(a.code), name, on, typing: canType && mayType(a, on, places, products), income: isSalesAccount(a),
    at: (m) => lineOf(m, on, a.code), base: baseOf(a), averaged: (m) => isAveraged(lineOf(m, on, a.code), cellsOn(m, a)),
    says: (m) => { const line = lineOf(m, on, a.code); return line ? saysOf(m, on, a, line, canType) : null; },
    pctSays: pctOfWhat(a, on, places), detail: panel(a, on),
  });
  const lineRow = (a: ForecastAccount): Omit<GridRow, 'id' | 'label'> => {
    const name = `${a.code} · ${a.name}`;
    const row = rowAt(a, dept, name);
    if (!all || !products.has(a.code)) return row;
    const open = !closed.has(a.code);
    const at = depts.columns.filter((c) => (canType && places.sell.includes(c.key)) || shown.some((m) => hasFigure(lineOf(m, c.key, a.code))));
    return {
      ...row,
      ...(open ? { under: at.map((c): GridRow => ({ id: `${LINE_ID.account(a.code)}:${c.key}`, label: c.label, ...rowAt(a, c.key, `${name}, ${c.label}`) })) } : {}),
      lead: (
        <button type="button" className={f.chevron} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the places of ${a.code}`} title={open ? 'Hide the places' : 'Show the places'}
          onClick={() => setClosed((cur) => new Set(open ? [...cur, a.code] : [...cur].filter((c) => c !== a.code)))}>{open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}</button>
      ),
    };
  };
  const shows = new Set(accounts.filter((a) => {
    if (anyIn(dept, a.code)) return true;
    const typedHere = canType && (mayType(a, dept, places, products) || (all && products.has(a.code)));
    return typedHere && (showEmpty || (isSalesAccount(a) && anyIn(ALL_DEPARTMENTS, a.code)));
  }).map((a) => a.code));

  const selling = places.sell.includes(dept) || dept === places.others;
  const off = keptToTyped(shown, actual.autoFill);
  const rows = shown.length === 0 ? [] : forecastTableRows({
    dept: all ? null : { name: deptLabel ?? dept, selling },
    scopes, views, blocks, showCodes: tools.showCodes, source: null, ...sources,
    shows: (code) => shows.has(code), line: lineRow, figure: () => null, apart: () => ({ first: [], last: [] }),
  });
  return (
    <ForecastSheet
      title="Forecast P&L · Performance" view="Performance" words={WORDS} fileBase="forecast-pnl-performance" salesSub="forecast, by sales orders" tools={tools} arrange={arrange} blocks={blocks}
      department={{ dept, label: deptLabel, selling, choices, choose, hint: placeHint(dept, places, canType) }}
      every={months} months={shown} views={views} columns={columns} rows={rows} split={depts} note={noteOf(over)}
      extra={canType ? <button type="button" className={f.toggle} onClick={() => setShowEmpty((x) => !x)}>{showEmpty ? 'Hide empty lines' : 'Show empty lines'}</button> : null}
      bar={(
        <>
          {canType && tools.mode === 'single' && shown.length > 1 && <p className={f.empty}>Whole range only shows: pick By month to type.</p>}
          {off && <p className={f.empty}>{off}</p>}
        </>
      )}
      instead={null}
    />
  );
}
