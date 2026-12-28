// ----------------------------------------------------------------------------
// ForecastPerformance — the Forecast P&L's Performance view (owner 2026-12-03:
// 我的 forecast P&L 也可能需要分 actual 和 performance， performance 就是根据
// project 的), beside the grid (Actual: Finance's figures).
//
// The fairs' own forecasts stand in for the sales, the cost of goods and the
// fair costs: each fair's typed forecast, else the last fair of the same
// organiser, venue and brand, in the month the fair starts (the server adds
// them up, services/fairForecastMonths.ts). Every other line is Finance's, as
// keyed on the grid (a % line of the month's Performance sales), else its
// 3-month average — the Department P&L's Performance over the 3 whole months
// before this one (owner 2026-12-11, his A), in grey; the accounts a fairs'
// line stands in for drop out (each fairs' line names them on hover). A
// supplier's rebates follow the month's mattress and sofa cost (owner 2026-12-28).
// By department (owner 2026-12-11: 「是不是可以用这数据算回forecast performance 的
// 每个department的pnl？」, then 「做」): All departments is the company, the
// departments added up; one department shows its part of every line and the
// charges between departments. `fdept` in the address names it. The arithmetic
// is vendor/shared/forecast-pnl.ts (departmentMonthFigures), the table and its
// tools the ones Actual has (forecastTable.ts, ForecastSheet.tsx; owner
// 2026-12-21). Months: the grid's, those with a fair and those typed in, from
// this month to a year ahead.
// Typed over (owner 2026-12-15: 「Forecast Performance 要可以手动更改，by amount or
// percentage (for department side那边也是）」, then 「做第 2 点」): with Finance's write
// permission every line is a box for RM and one for % (the sales and the service
// take RM). On a department it is typed for that department; on All departments
// it is given out by the line's usual shares, asking first where departments have
// typed their own (forecastReplaceAsk.ts). Saved as each box is left; a typed box
// is coloured, and emptied it goes back to the figure above.
// ----------------------------------------------------------------------------
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { todayMyt } from '../../vendor/scm/lib/dates';
import {
  FAIR_LINES, LINE_ID, costRebates, fairColumn, nextMonth, ownOf, standInCodes, typedOn,
  type DepartmentGrid, type FairForecast, type FairLineDef, type FairMonth, type FairStandIns, type ForecastAccount, type ForecastBlockKey, type ForecastGrid, type SupplierGrid,
  type SupplierPurchases,
} from '../../vendor/shared/forecast-pnl';
import type { RebateKind } from '../../vendor/shared/forecast-rebates';
import { useForecastDepartments, useForecastFairs, useForecastTyped, useTypeForecast } from '../../vendor/scm/lib/forecast-queries';
import { writeFailedAs } from '../../vendor/scm/lib/mutation-error';
import type { DrillRow } from './DepartmentPnlLines';
import { ForecastSheet } from './ForecastSheet';
import { SourcePanel, linesBehind, sourceRow, tableSources } from './ForecastSource';
import { useForecastDepartment, type ForecastTools, type useUnread } from './ForecastTools';
import { ForecastTypedBox, type TypeFigure } from './ForecastTypedBox';
import { fmtBp, windowName, type ActualLine } from './forecastActualView';
import {
  ALL_DEPARTMENTS, boxText, departmentChoices, departmentHint, departmentMonths, pctOfSales, typedByDepartments, typingOf, viewOf,
  type BoxKind, type MonthView, type ShownFigure,
} from './forecastPerformanceView';
import { useReplaceAsk } from './forecastReplaceAsk';
import type { ForecastBlock } from './forecastRows';
import { figuresOver, forecastColumns, forecastTableRows, lineCells, monthsWithin } from './forecastTable';
import type { GridRow } from './reports/FinanceGrid';
import { ReportMessage } from './reports/reportParts';
import { monthName } from './reports/statementColumns';
import f from './reports/Forecast.module.css';

const MONTHS_AHEAD = 11;
const SERVER_MONTHS_MAX = 24;
const plus = (m: string, n: number): string => {
  let x = m;
  for (let i = 0; i < n; i += 1) x = nextMonth(x);
  return x;
};

/** The months the fairs are read for: from this month (or the grid's first, if earlier)
    to a year ahead (or the grid's last, if later), 24 at most. */
export function performanceRange(gridMonths: readonly string[], today: string): { from: string; to: string } {
  const first = gridMonths[0];
  const last = gridMonths[gridMonths.length - 1];
  const from = first && first < today ? first : today;
  const ahead = plus(today, MONTHS_AHEAD);
  const to = last && last > ahead ? last : ahead;
  const cap = plus(from, SERVER_MONTHS_MAX - 1);
  return { from, to: to > cap ? cap : to };
}

/** The months the view shows: those on the grid or typed in and those with a fair, inside the range, in order. */
export function performanceMonths(keyed: readonly string[], fairs: readonly FairMonth[], range: { from: string; to: string }): string[] {
  const all = new Set([...keyed, ...fairs.filter((m) => m.events > 0).map((m) => m.month)]);
  return [...all].filter((m) => m >= range.from && m <= range.to).sort();
}

/** The hover text of a fairs' line: the accounts it stands in for. */
export const standInTitle = (line: FairLineDef, standIns: FairStandIns): string => {
  const codes = standIns[line.standsIn] ?? [];
  return codes.length > 0 ? `From the fairs' forecasts. Stands in for ${codes.join(', ')}.` : "From the fairs' forecasts.";
};

const FAIRS_LABEL = 'Fairs (forecast)';
const noteOf = (avgWindow: string | null, selling: string | null): string =>
  "Performance: the fairs' own forecasts stand in for the sales, the cost of goods and the fair costs — each fair's typed forecast, "
  + 'else the actual of the last fair with the same organiser, venue and brand — counted in the month the fair starts, as Project Overview counts them. '
  + "Every other line is Finance's as keyed on Actual (a line keyed as a % is of the month's Performance sales), "
  + `else its monthly average over ${avgWindow ?? 'the 3 whole months before this one'} in the Department P&L's Performance, shown in grey. `
  + "A supplier's rebates follow the month's mattress & sofa cost: the goods bought from it at their share of that cost over the same months, then its own terms. "
  + "The accounts a fairs' line stands in for are left out (hover a fairs' figure to see them). The fairs' transport fee is no line: "
  + "delivery is Operation's and Logistics' own cost, in their averages. "
  + `By department: the fairs' lines are ${selling ?? 'the selling department'}'s, their setup and dismantle transport Setup & dismantle's; `
  + "a keyed line is split as its account's average is, and what is keyed on Actual for one department is that department's; "
  + "the departments charge each other their rates of the fairs' sales excluding service. "
  + 'A figure typed here, in RM or as a % of the month\'s sales, stands in place of all that for its department; typed on All departments it is shared out by '
  + "the line's averages (it asks first where departments have typed their own); its box emptied, the system's figure is back. A typed Sales moves the cost of goods, the commission and the merchandise with it, "
  + 'at the share of sales they had, unless they are typed too. Actual and the Cash Flow do not take what is typed here. '
  + 'Click a figure, or the i beside a box, for where it comes from. '
  + 'Nothing here posts to the books.';

const WORDS = "the fairs' forecasts and Finance's other lines";
const KEYED = 'As keyed on Actual.';
const FAIR_HOW: Record<'actual' | 'forecast' | 'last_event', string> = {
  actual: "The fair's own figure.", forecast: "The fair's typed forecast.", last_event: "The actual of the last fair with the same organiser, venue and brand.",
};
const hasFigure = (x: ShownFigure | undefined): x is ShownFigure => x !== undefined && (x.amountSen !== 0 || x.typed !== null);

type MonthRebate = ReturnType<typeof costRebates>[number];
/** How one line of a supplier's rebates is worked out for a month whose mattress & sofa cost is `costSen`. */
export function rebateSays(r: MonthRebate, kind: RebateKind, costSen: number, over: string): string {
  const goods = `${r.label}'s goods this month: ${fmtBp(r.costBp)}% of the mattress & sofa cost of ${fmtSenPlain(costSen)}, ${fmtSenPlain(r.goodsSen)}, as over ${over}.`;
  if (kind === 'display') return `${fmtBp(r.displayBp)}% of its goods, as the display discounts on its POs were. ${goods}`;
  const [bp, baseSen] = kind === 'sponsor' ? [r.sponsorBp, r.sponsorBaseSen] : [r.salesBp, r.salesBaseSen];
  return `${fmtBp(bp)}% of ${fmtSenPlain(baseSen)}, the part of its goods the rebate is given on. ${goods}`;
}

type Props = {
  grid: ForecastGrid;
  sup: SupplierGrid;
  departments: DepartmentGrid;
  accounts: ForecastAccount[];
  purchases: SupplierPurchases;
  blocks: ForecastBlock[];
  tools: ForecastTools;
  unread: ReturnType<typeof useUnread>;
  say: (text: string) => void;
};

export function ForecastPerformance({ grid, sup, departments, accounts, purchases, blocks, tools, unread, say }: Props) {
  const today = todayMyt().slice(0, 7);
  const gridMonths = useMemo(() => [...new Set([...Object.keys(grid), ...Object.keys(departments)])].sort(), [grid, departments]);
  const range = useMemo(() => performanceRange(gridMonths, today), [gridMonths, today]);
  const q = useForecastFairs(range.from, range.to, true);
  const sellsAtFairs = q.data?.sellsAtFairs === true;
  const dq = useForecastDepartments(sellsAtFairs);
  const tq = useForecastTyped(sellsAtFairs);
  const { typed, type } = useTypeForecast(tq.data?.months);
  const canType = useAuth().can('scm.payment_voucher.write');
  const [showEmpty, setShowEmpty] = useState(false);
  const depts = dq.data?.departments ?? null;
  const standIns = useMemo<FairStandIns>(() => q.data?.standIns ?? {}, [q.data]);
  const replaced = useMemo(() => standInCodes(standIns), [standIns]);
  const months = useMemo(() => performanceMonths([...gridMonths, ...Object.keys(typed ?? {})], q.data?.months ?? [], range), [gridMonths, typed, q.data, range]);
  const byMonth = useMemo(
    () => (depts && typed ? departmentMonths(months, grid, sup, departments, accounts, purchases, q.data?.months ?? [], replaced, depts, typed) : {}),
    [months, grid, sup, departments, accounts, purchases, q.data, replaced, depts, typed],
  );
  const choices = useMemo(() => departmentChoices(Object.values(byMonth)), [byMonth]);
  const { dept, label: deptLabel, choose } = useForecastDepartment(choices);
  const all = dept === ALL_DEPARTMENTS;
  const views = useMemo<Record<string, MonthView | undefined>>(
    () => Object.fromEntries(Object.entries(byMonth).map(([m, x]) => [m, viewOf(x, dept)])),
    [byMonth, dept],
  );
  const linesAt = useMemo(() => new Map(Object.entries(views).map(([m, v]) => [m, new Map(v?.lines.map((l) => [l.code, l]))])), [views]);
  const shown = useMemo(() => monthsWithin(months, tools.from, tools.to), [months, tools.from, tools.to]);
  const { columns, scopes } = forecastColumns({ months: shown, mode: tools.mode, showPct: tools.showPct, typing: canType, tools: () => null });
  const codes = useMemo(
    () => new Set(shown.flatMap((m) => [...(linesAt.get(m)?.keys() ?? [])]).concat(showEmpty ? accounts.map((a) => a.code) : []).filter((c) => !replaced.has(c))),
    [shown, linesAt, showEmpty, accounts, replaced],
  );

  const now = useRef({ depts, typed, dept });
  useEffect(() => { now.current = { depts, typed, dept }; });
  const ask = useReplaceAsk();
  const onType = useCallback<TypeFigure>((month, line, name, cell) => {
    const { depts: split, typed: before, dept: on } = now.current;
    if (!split || !before) return;
    const theirs = on === ALL_DEPARTMENTS ? typedByDepartments(split, before, month, line) : {};
    ask({ line: name, month, theirs, columns: split.columns, by: cell }, () => {
      const figure = `${name}, ${monthName(month)}`;
      void type(typingOf(split, now.current.typed ?? before, on, month, line, cell)).then(
        () => say(cell ? `${figure}: saved` : `${figure}: back to the system's figure`),
        writeFailedAs(`${figure} was not saved`),
      );
    });
  }, [ask, type, say]);

  if (q.isError) return <ReportMessage tone="error">{q.error instanceof Error && q.error.message ? q.error.message : 'The fairs could not be read.'}</ReportMessage>;
  if (!q.data) return <ReportMessage>Reading the fairs…</ReportMessage>;
  if (!q.data.sellsAtFairs) return <ReportMessage>This company does not sell at fairs, so its forecast has no Performance view.</ReportMessage>;
  if (dq.isError) return <ReportMessage tone="error">{dq.error instanceof Error && dq.error.message ? dq.error.message : "The last 3 months' P&L could not be read."}</ReportMessage>;
  if (tq.isError) return <ReportMessage tone="error">{tq.error instanceof Error && tq.error.message ? tq.error.message : 'The typed figures could not be read.'}</ReportMessage>;
  if (!depts || !typed) return <ReportMessage>Reading the last 3 months&apos; P&amp;L for the averages…</ReportMessage>;

  const fairs: readonly FairForecast[] = q.data.fairs ?? [];
  const averaged = `Its monthly average over ${windowName(depts.months)}, not keyed on Actual.`;
  const sources = tableSources({
    basis: 'performance', dept, label: deptLabel, scopes, views, between: depts.between, averaged, averagedOver: depts.months, teams: dq.data?.teams ?? [], lines: depts.lines,
  });
  const monthsOf = (key: string): readonly string[] => scopes.get(key) ?? [];
  const salesOf = (m: string): number => views[m]?.salesSen ?? 0;
  const lineAt = (m: string, code: string): ActualLine | undefined => linesAt.get(m)?.get(code);
  const fairAt = (m: string, key: FairLineDef['key']): ShownFigure | undefined => views[m]?.fairs.find((x) => x.key === key);
  const figureAt = (m: string, id: string): ShownFigure | undefined => views[m]?.figures.find((x) => x.id === id);

  const typedSays = (m: string, id: string, x: ShownFigure, typing: boolean): string => {
    const cells = typedOn(typed, m, id);
    const whose = all ? ` for ${depts.columns.filter((c) => c.key in cells).map((c) => c.label).join(', ')}` : '';
    return `Typed${whose}. The system's figure is ${fmtSenPlain(x.systemSen)}.${typing ? ' Empty the box to go back to it.' : ''}`;
  };
  type Line = { id: string; name: string; at: (m: string) => ShownFigure | undefined; averages: (m: string) => boolean; income: boolean; says: (m: string) => string | null; detail: GridRow['detail'] };
  const figureRow = ({ id, name, at, averages, income, says, detail }: Line): Omit<GridRow, 'id' | 'label'> => ({
    ...lineCells(scopes, (m) => at(m)?.amountSen ?? 0, salesOf, (m) => {
      const x = at(m);
      const sen = hasFigure(x) ? x.amountSen : null;
      const avg = sen !== null && !x?.typed && averages(m);
      const title = x?.typed ? typedSays(m, id, x, canType) : avg ? averaged : sen !== null ? says(m) : null;
      const look = x?.typed ? 'typed' as const : avg ? 'average' as const : null;
      if (!canType) return { sen, look, title, boxes: null };
      const box = (kind: BoxKind) => {
        const cellKey = `performance ${m} ${id} ${dept} ${kind}`;
        return (
          <ForecastTypedBox cellKey={cellKey} month={m} line={id} name={name} kind={kind} income={income} amountSen={x?.amountSen ?? 0} bp={x?.bp ?? null} typed={x?.typed ?? null}
            rest={boxText(kind, x, salesOf(m))} averaged={avg} title={[monthName(m), title].filter(Boolean).join('. ')} unread={ownOf(unread.unread, cellKey) ?? null}
            onType={onType} onUnread={unread.keep} />
        );
      };
      return {
        sen, look, title: null,
        boxes: <>{box('amount')}{tools.showPct && (income ? <span className={f.share}>{sen === null ? '' : pctOfSales(sen, salesOf(m))}</span> : box('percent'))}</>,
      };
    }),
    zeroShows: shown.some((m) => { const x = at(m); return x?.amountSen === 0 && x.typed !== null; }),
    detail,
  });
  const panel = (title: string, rowsOf: (m: string) => DrillRow[], has: (m: string) => boolean, ask: Parameters<typeof SourcePanel>[0]['ask']): GridRow['detail'] => (key, close) =>
    (monthsOf(key).some(has) ? <SourcePanel title={title} sub={sources.sub(key)} ask={ask} onClose={close} rows={() => monthsOf(key).filter(has).flatMap(rowsOf)} /> : null);

  const fairRows = (l: FairLineDef) => (m: string): DrillRow[] => {
    const id = LINE_ID.fair(l.key);
    const x = fairAt(m, l.key);
    if (!hasFigure(x)) return [];
    const at = { month: m, account: l.label };
    if (x.typed) return [sourceRow({ ...at, id: `${m}:${id}`, sen: x.amountSen, how: typedSays(m, id, x, false) })];
    const own = fairs.flatMap((p) => {
      const line = p.month === m ? p.lines[l.key] : undefined;
      return line ? [sourceRow({ ...at, id: `${m}:${id}:${p.id}`, day: p.start, sen: line.sen, text: p.name, how: FAIR_HOW[line.source] })] : [];
    });
    const rest = x.amountSen - own.reduce((s, r) => s + r.sen, 0);
    if (rest === 0) return own;
    const moved = Object.keys(typedOn(typed, m, LINE_ID.fair('sales'))).length > 0;
    return [...own, sourceRow({ ...at, id: `${m}:${id}:rest`, sen: rest, how: moved ? 'Moved with the sales typed for the month.' : own.length === 0 ? standInTitle(l, standIns) : 'Rounding.' })];
  };
  const fairLine = (l: FairLineDef): GridRow => ({
    id: LINE_ID.fair(l.key), label: l.label,
    ...figureRow({
      id: LINE_ID.fair(l.key), name: l.label, at: (m) => fairAt(m, l.key), averages: () => false, income: l.block === 'tradingIncome', says: () => standInTitle(l, standIns),
      detail: panel(l.label, fairRows(l), (m) => hasFigure(fairAt(m, l.key)), null),
    }),
  });
  const takesFairLine = (key: FairLineDef['key']): boolean => all || fairColumn(depts, key) === dept;
  const fairGroup = (key: ForecastBlockKey): GridRow[] => {
    const lines = FAIR_LINES.filter((l) => l.block === key && (shown.some((m) => hasFigure(fairAt(m, l.key))) || (showEmpty && takesFairLine(l.key))));
    if (lines.length === 0) return [];
    return [{
      id: `${key}:fairs`, label: FAIRS_LABEL, kids: lines.map(fairLine),
      ...figuresOver(scopes, (m) => lines.reduce((s, l) => s + (fairAt(m, l.key)?.amountSen ?? 0), 0), salesOf),
      detail: panel(FAIRS_LABEL, (m) => lines.flatMap((l) => fairRows(l)(m)), (m) => lines.some((l) => hasFigure(fairAt(m, l.key))), null),
    }];
  };

  type Part = ShownFigure & { keyed?: ActualLine['keyed'] };
  const partsRows = (id: string, account: string, says: (m: string, x: Part) => string, at: (d: Pick<MonthView, 'lines' | 'figures'>) => Part | undefined) => (m: string): DrillRow[] => {
    const how = (x: Part): string => (x.typed ? typedSays(m, id, x, false) : says(m, x));
    if (!all) { const x = views[m] && at(views[m]); return hasFigure(x) ? [sourceRow({ id: m, month: m, sen: x.amountSen, account, how: how(x) })] : []; }
    return (m in byMonth ? byMonth[m].departments : []).flatMap((d) => {
      const x = at(d);
      return hasFigure(x) ? [sourceRow({ id: `${m}:${d.key}`, month: m, row: d.label, sen: x.amountSen, account, how: x.typed ? `Typed. The system's figure is ${fmtSenPlain(x.systemSen)}.` : how(x) })] : [];
    });
  };
  const accountRow = (a: ForecastAccount): Omit<GridRow, 'id' | 'label'> => {
    const name = `${a.code} · ${a.name}`;
    const id = LINE_ID.account(a.code);
    const usual = shown.map((m) => lineAt(m, a.code)).find((l) => l?.keyed === 'average' && l.typed === null);
    return figureRow({
      id, name, at: (m) => lineAt(m, a.code), averages: (m) => lineAt(m, a.code)?.keyed === 'average', income: false, says: () => KEYED,
      detail: panel(name, partsRows(id, name, (_m, x) => (x.keyed === 'average' ? averaged : KEYED), (d) => d.lines.find((l) => l.code === a.code)), (m) => hasFigure(lineAt(m, a.code)),
        usual ? linesBehind({ basis: 'performance', dept, block: usual.block, key: a.code, months: depts.months }) : null),
    });
  };
  const costOf = (m: string): number => fairAt(m, 'cogs_matt_sofa')?.amountSen ?? 0;
  const rebateAt = (own: string): ((m: string) => string) | null => {
    const i = depts.rebates.findIndex((r) => r.lines.some((l) => l.id === own));
    const kind = depts.rebates[i]?.lines.find((l) => l.id === own)?.kind;
    return kind ? (m) => rebateSays(costRebates(depts.rebates, costOf(m))[i]!, kind, costOf(m), windowName(depts.months)) : null;
  };
  const figureRows = (key: ForecastBlockKey): GridRow[] => {
    const empty = [...depts.figures, ...depts.rebates.flatMap((r) => r.lines.map((l) => ({ ...l, block: 'otherIncome' as const })))];
    const every = [...shown.flatMap((m) => views[m]?.figures ?? []), ...(showEmpty ? empty : [])].filter((x) => x.block === key);
    return [...new Map(every.map((x) => [x.id, x.label] as const))].map(([own, label]): GridRow => {
      const id = LINE_ID.figure(own);
      const rebate = rebateAt(own);
      return {
        id, label,
        ...figureRow({
          id, name: label, at: (m) => figureAt(m, own), averages: () => rebate === null, income: false, says: (m) => rebate?.(m) ?? null,
          detail: panel(label, partsRows(id, label, (m) => rebate?.(m) ?? averaged, (d) => d.figures.find((x) => x.id === own)), (m) => hasFigure(figureAt(m, own)),
            linesBehind({ basis: 'performance', dept, block: key, key: own, months: depts.months })),
        }),
      };
    });
  };

  const eventsOf = (key: string): number => monthsOf(key).reduce((s, m) => s + (views[m]?.events ?? 0), 0);
  const fairsStarting: GridRow = {
    id: 'fairs-count', label: 'Fairs starting in the month', int: true,
    cells: Object.fromEntries([...scopes].map(([key, ms]) => {
      const estimated = ms.reduce((s, m) => s + (views[m]?.estimated ?? 0), 0);
      const n = eventsOf(key);
      return [key, { sen: n, look: null, title: n === 0 ? null : `${estimated} of them with an estimate on some line: a typed forecast or the last fair's actual`, boxes: null }];
    })),
    detail: panel('Fairs starting in the month, with their sales', (m) => fairs.filter((p) => p.month === m).map((p) => {
      const sales = p.lines.sales;
      return sourceRow({ id: String(p.id), month: m, day: p.start, sen: sales?.sen ?? 0, text: p.name, how: sales ? FAIR_HOW[sales.source] : 'No sales figure yet.' });
    }), (m) => fairs.some((p) => p.month === m), null),
  };

  const rows = shown.length === 0 ? [] : forecastTableRows({
    dept: all ? null : { name: deptLabel ?? dept, selling: dept === depts.selling },
    scopes, views, blocks, showCodes: tools.showCodes, source: fairsStarting, ...sources,
    shows: (code) => codes.has(code), line: accountRow, apart: (key) => ({ first: fairGroup(key), last: figureRows(key) }),
  });
  return (
    <ForecastSheet
      title="Forecast P&L · Performance" view="Performance" words={WORDS} fileBase="forecast-pnl-performance" salesSub="forecast, by sales orders" tools={tools}
      department={{ dept, label: deptLabel, choices, choose, hint: departmentHint(dept, canType) }}
      every={months} months={shown} views={views} columns={columns} rows={rows} split={depts}
      note={noteOf(depts.months.length > 0 ? windowName(depts.months) : null, depts.columns.find((c) => c.key === depts.selling)?.label ?? null)}
      extra={canType ? <button type="button" className={f.toggle} onClick={() => setShowEmpty((x) => !x)}>{showEmpty ? 'Hide empty lines' : 'Show empty lines'}</button> : null}
      bar={canType && tools.mode === 'single' && shown.length > 1 ? <p className={f.empty}>Whole range only shows: pick By month to type.</p> : null}
      instead={months.length === 0 ? <p className={f.empty}>No fair starts from {monthName(range.from)} to {monthName(range.to)}, and no month is on the grid.</p> : null}
    />
  );
}
