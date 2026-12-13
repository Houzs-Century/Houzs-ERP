// ----------------------------------------------------------------------------
// ForecastPerformance — the Forecast P&L's Performance view (owner 2026-12-03:
// 我的 forecast P&L 也可能需要分 actual 和 performance， performance 就是根据
// project 的). Read-only, beside the grid (Actual: Finance's figures).
//
// The fairs' own forecasts stand in for the sales, the cost of goods and the
// fair costs: each fair's typed forecast, else the last fair of the same
// organiser, venue and brand, in the month the fair starts (the server adds
// them up, services/fairForecastMonths.ts). Every other line is Finance's, as
// keyed on the grid (a % line of the month's Performance sales), else its
// 3-month average — the Department P&L's Performance over the 3 whole months
// before this one (owner 2026-12-11, his A), in italics; the accounts a fairs'
// line stands in for drop out (each fairs' line names them on hover).
// By department (owner 2026-12-11: 「是不是可以用这数据算回forecast performance 的
// 每个department的pnl？」, then 「做」): All departments is the company, the
// departments added up; one department shows its part of every line and the
// charges between departments before its profit. `fdept` in the address names
// it. The arithmetic is vendor/shared/forecast-pnl.ts (performanceMonthFigures,
// departmentMonthFigures). Months: the grid's and those with a fair, from this
// month to a year ahead. Excel / PDF / Print of the table as shown.
// ----------------------------------------------------------------------------
import { Fragment, useEffect, useMemo, type ReactElement } from 'react';
import { useSearchParams } from 'react-router-dom';
import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import {
  FAIR_LINES, nextMonth, sortedMonths, standInCodes,
  type FairLineDef, type FairMonth, type FairStandIns, type ForecastAccount, type ForecastBlockKey, type ForecastGrid, type SupplierGrid,
} from '../../vendor/shared/forecast-pnl';
import { AMOUNT_COLUMN, type ReportSheet, type SheetRow } from '../../vendor/scm/lib/report-sheet';
import { useForecastDepartments, useForecastFairs } from '../../vendor/scm/lib/forecast-queries';
import { ReportExports, ReportHeaderActions, ReportMessage, Segmented } from './reports/reportParts';
import { monthName } from './reports/statementColumns';
import type { ForecastBlock, ForecastRow } from './forecastRows';
import { ALL_DEPARTMENTS, departmentChoices, departmentMonths, viewOf, type MonthView } from './forecastPerformanceView';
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

/** The months the view shows: the grid's and those with a fair, inside the range, in order. */
export function performanceMonths(gridMonths: readonly string[], fairs: readonly FairMonth[], range: { from: string; to: string }): string[] {
  const all = new Set([...gridMonths, ...fairs.filter((m) => m.events > 0).map((m) => m.month)]);
  return [...all].filter((m) => m >= range.from && m <= range.to).sort();
}

/** The hover text of a fairs' line: the accounts it stands in for. */
export const standInTitle = (line: FairLineDef, standIns: FairStandIns): string => {
  const codes = standIns[line.standsIn] ?? [];
  return codes.length > 0 ? `From the fairs' forecasts. Stands in for ${codes.join(', ')}.` : "From the fairs' forecasts.";
};

const pctOfSales = (sen: number, salesSen: number): string => {
  if (salesSen === 0) return '—';
  const pct = Math.round((sen / salesSen) * 1000) / 10;
  return `${(pct === 0 ? 0 : pct).toFixed(1)}%`;
};
const FAIRS_LABEL = 'Fairs (forecast)';
const BETWEEN_LABEL = 'Charges between departments';
const noteOf = (avgWindow: string | null, selling: string | null): string =>
  "Performance: the fairs' own forecasts stand in for the sales, the cost of goods and the fair costs — each fair's typed forecast, "
  + 'else the actual of the last fair with the same organiser, venue and brand — counted in the month the fair starts, as Project Overview counts them. '
  + "Every other line is Finance's as keyed on Actual (a line keyed as a % is of the month's Performance sales), "
  + `else its monthly average over ${avgWindow ?? 'the 3 whole months before this one'} in the Department P&L's Performance, shown in italics. `
  + "The accounts a fairs' line stands in for are left out (hover a fairs' line to see them). The fairs' transport fee is no line: "
  + "delivery is Operation's and Logistics' own cost, in their averages. "
  + `By department: the fairs' lines are ${selling ?? 'the selling department'}'s, their setup and dismantle transport Setup & dismantle's; `
  + "a keyed line is split as its account's average is; the departments charge each other their rates of the fairs' sales excluding service. "
  + 'Nothing here posts to the books.';

type Props = {
  grid: ForecastGrid;
  sup: SupplierGrid;
  accounts: ForecastAccount[];
  blocks: ForecastBlock[];
  today: string;
  onSubtitle: (text: string | null) => void;
};

export function ForecastPerformance({ grid, sup, accounts, blocks, today, onSubtitle }: Props) {
  const gridMonths = useMemo(() => sortedMonths(grid), [grid]);
  const range = useMemo(() => performanceRange(gridMonths, today), [gridMonths, today]);
  const q = useForecastFairs(range.from, range.to, true);
  const dq = useForecastDepartments(q.data?.sellsAtFairs === true);
  const depts = dq.data?.departments ?? null;
  const standIns = useMemo<FairStandIns>(() => q.data?.standIns ?? {}, [q.data]);
  const replaced = useMemo(() => standInCodes(standIns), [standIns]);
  const months = useMemo(() => performanceMonths(gridMonths, q.data?.months ?? [], range), [gridMonths, q.data, range]);
  const byMonth = useMemo(
    () => departmentMonths(months, grid, sup, accounts, q.data?.months ?? [], replaced, depts),
    [months, grid, sup, accounts, q.data, replaced, depts],
  );
  const choices = useMemo(() => departmentChoices(Object.values(byMonth)), [byMonth]);
  const [params, setParams] = useSearchParams();
  const asked = params.get('fdept');
  const dept = asked && choices.some((c) => c.value === asked) ? asked : ALL_DEPARTMENTS;
  const deptLabel = dept === ALL_DEPARTMENTS ? null : choices.find((c) => c.value === dept)?.label ?? null;
  const setDept = (v: string) => setParams((cur) => {
    const next = new URLSearchParams(cur);
    if (v === ALL_DEPARTMENTS) next.delete('fdept'); else next.set('fdept', v);
    return next;
  }, { replace: true });
  const views = useMemo<Record<string, MonthView | undefined>>(
    () => Object.fromEntries(Object.entries(byMonth).map(([m, x]) => [m, viewOf(x, dept)])),
    [byMonth, dept],
  );

  const first = months[0];
  const last = months[months.length - 1];
  const avgWindow = depts && depts.months.length > 0 ? `${monthName(depts.months[0]!)} – ${monthName(depts.months[depts.months.length - 1]!)}` : null;
  const avgTitle = avgWindow ? `Its monthly average over ${avgWindow}, not keyed on Actual.` : 'Its 3-month average, not keyed on Actual.';
  const selling = depts ? depts.columns.find((c) => c.key === depts.selling)?.label ?? null : null;
  const note = noteOf(avgWindow, selling);
  const subtitle = first && last
    ? `${monthName(first)} – ${monthName(last)} · Performance: the fairs' forecasts with Finance's other lines, else their 3-month average${deptLabel ? ` · ${deptLabel}` : ''}`
    : null;
  useEffect(() => { onSubtitle(subtitle); }, [subtitle, onSubtitle]);

  const fairAmount = (m: string, key: FairLineDef['key']): number => views[m]?.fairs.find((x) => x.key === key)?.amountSen ?? 0;
  const lineOf = (m: string, code: string) => views[m]?.lines.find((l) => l.code === code);
  const hasLine = (code: string): boolean => !replaced.has(code) && months.some((m) => lineOf(m, code) != null);
  const amountOf = (m: string, codes: readonly string[]): number => codes.reduce((s, c) => s + (hasLine(c) ? lineOf(m, c)?.amountSen ?? 0 : 0), 0);
  const fairLinesOf = (key: ForecastBlockKey): FairLineDef[] => FAIR_LINES.filter((l) => l.block === key && months.some((m) => fairAmount(m, l.key) !== 0));
  const fairsTotal = (m: string, lines: readonly FairLineDef[]): number => lines.reduce((s, l) => s + fairAmount(m, l.key), 0);
  const financeRows = (b: ForecastBlock): ForecastRow[] => b.rows.filter((r) => (r.kind === 'account' ? hasLine(r.account.code) : r.codes.some(hasLine)));
  const isAverage = (m: string, code: string): boolean => lineOf(m, code)?.keyed === 'average';
  const figureRows = (key: ForecastBlockKey): Array<{ id: string; label: string }> => {
    const seen = new Map<string, string>();
    for (const m of months) for (const x of views[m]?.figures ?? []) if (x.block === key && !seen.has(x.id)) seen.set(x.id, x.label);
    return [...seen].map(([id, label]) => ({ id, label }));
  };
  const figureOf = (m: string, id: string): number => views[m]?.figures.find((x) => x.id === id)?.amountSen ?? 0;
  const betweenRows = (): Array<{ id: string; label: string; averaged: boolean }> => {
    const seen = new Map<string, { label: string; averaged: boolean }>();
    for (const m of months) for (const x of views[m]?.between ?? []) if (!seen.has(x.id)) seen.set(x.id, { label: x.label, averaged: x.averaged });
    return [...seen].map(([id, x]) => ({ id, ...x }));
  };
  const betweenLabel = (x: { label: string; averaged: boolean }): string => (x.averaged ? `${x.label} (3-month average)` : x.label);
  const betweenOf = (m: string, id: string): number => views[m]?.between.filter((x) => x.id === id).reduce((s, x) => s + x.amountSen, 0) ?? 0;
  const salesOf = (m: string): number => views[m]?.salesSen ?? 0;
  const blockTotal = (key: ForecastBlockKey, m: string): number => {
    const t = views[m]?.totals;
    if (!t) return 0;
    switch (key) {
      case 'tradingIncome': return t.tradingIncomeSen;
      case 'costOfSales': return t.costOfSalesSen;
      case 'otherIncome': return t.otherIncomeSen;
      case 'expenses': return t.expensesSen;
      default: return t.taxationSen;
    }
  };
  const afterOf = (key: ForecastBlockKey): { id: string; label: string; sen: (m: string) => number } | null => {
    if (key === 'costOfSales') return { id: 'gross-profit', label: 'GROSS PROFIT', sen: (m) => views[m]?.totals.grossProfitSen ?? 0 };
    if (key === 'expenses') return { id: 'profit-before-tax', label: 'PROFIT BEFORE TAX', sen: (m) => views[m]?.totals.profitBeforeTaxSen ?? 0 };
    if (key === 'taxation') return { id: 'net-profit', label: 'NET PROFIT', sen: (m) => views[m]?.totals.netProfitSen ?? 0 };
    return null;
  };
  const fairsCount = (m: string): string => {
    const n = views[m]?.events ?? 0;
    return `${n} ${n === 1 ? 'fair' : 'fairs'}`;
  };
  const fairsCountTitle = (m: string): string | undefined => {
    if ((views[m]?.events ?? 0) === 0) return undefined;
    const e = views[m]?.estimated ?? 0;
    return `${e} of them with an estimate on some line: a typed forecast or the last fair's actual`;
  };

  const sheet = (): ReportSheet | null => {
    if (!first || !last) return null;
    const rows: SheetRow[] = [{ kind: 'row', depth: 0, label: 'Fairs starting in the month', cells: months.map((m) => views[m]?.events ?? 0) }];
    const between = betweenRows();
    for (const b of blocks) {
      rows.push({ kind: 'block', depth: 0, label: b.title, cells: [] });
      const fl = fairLinesOf(b.key);
      if (fl.length > 0) {
        rows.push({ kind: 'category', depth: 1, label: FAIRS_LABEL, cells: months.map((m) => fairsTotal(m, fl)) });
        for (const l of fl) rows.push({ kind: 'row', depth: 2, label: l.label, cells: months.map((m) => fairAmount(m, l.key)) });
      }
      for (const r of financeRows(b)) {
        if (r.kind === 'category') rows.push({ kind: 'category', depth: r.depth, label: r.label, cells: months.map((m) => amountOf(m, r.codes)) });
        else rows.push({ kind: 'row', depth: r.depth, label: `${r.account.code} · ${r.account.name}`, cells: months.map((m) => lineOf(m, r.account.code)?.amountSen ?? 0) });
      }
      for (const x of figureRows(b.key)) rows.push({ kind: 'row', depth: 1, label: x.label, cells: months.map((m) => figureOf(m, x.id)) });
      rows.push({ kind: 'total', depth: 0, label: `TOTAL ${b.title.toUpperCase()}`, cells: months.map((m) => blockTotal(b.key, m)) });
      if (b.key === 'expenses' && between.length > 0) {
        rows.push({ kind: 'block', depth: 0, label: BETWEEN_LABEL, cells: [] });
        for (const x of between) rows.push({ kind: 'row', depth: 1, label: betweenLabel(x), cells: months.map((m) => betweenOf(m, x.id)) });
        rows.push({ kind: 'total', depth: 0, label: `TOTAL ${BETWEEN_LABEL.toUpperCase()}`, cells: months.map((m) => views[m]?.totals.betweenSen ?? 0) });
      }
      const after = afterOf(b.key);
      if (after) rows.push({ kind: 'net', depth: 0, label: after.label, cells: months.map(after.sen) });
    }
    return {
      title: deptLabel ? `Forecast P&L · Performance · ${deptLabel}` : 'Forecast P&L · Performance',
      subtitle: `${monthName(first)} – ${monthName(last)} · the fairs' forecasts with Finance's other lines, else their 3-month average`,
      meta: [
        { label: 'Period', value: `${monthName(first)} – ${monthName(last)}` }, { label: 'View', value: 'Performance (by fairs)' },
        { label: 'Department', value: deptLabel ?? 'All departments' },
      ],
      tables: [{ columns: months.map((m) => AMOUNT_COLUMN(monthName(m))), rows }],
      notes: [note],
    };
  };

  if (q.isError) return <ReportMessage tone="error">{q.error instanceof Error && q.error.message ? q.error.message : 'The fairs could not be read.'}</ReportMessage>;
  if (!q.data) return <ReportMessage>Reading the fairs…</ReportMessage>;
  if (!q.data.sellsAtFairs) return <ReportMessage>This company does not sell at fairs, so its forecast has no Performance view.</ReportMessage>;
  if (dq.isError) return <ReportMessage tone="error">{dq.error instanceof Error && dq.error.message ? dq.error.message : "The last 3 months' P&L could not be read."}</ReportMessage>;
  if (!dq.data) return <ReportMessage>Reading the last 3 months&apos; P&amp;L for the averages…</ReportMessage>;

  const colSpan = 1 + months.length * 2;
  const amountCells = (key: string, sen: (m: string) => number, strong = false, averaged: (m: string) => boolean = () => false): ReactElement[] => months.map((m) => {
    const v = sen(m);
    const avg = v !== 0 && averaged(m);
    return (
      <Fragment key={`${key}:${m}`}>
        <td className={`${f.cell} ${v < 0 && strong ? f.loss : ''} ${avg ? f.avgCell : ''}`} title={avg ? avgTitle : undefined}>{fmtSenPlain(v)}</td>
        <td className={f.pctCell}>{pctOfSales(v, salesOf(m))}</td>
      </Fragment>
    );
  });
  const pad = (depth: number, extra = 0): number => 12 + (depth - 1) * 18 + extra;
  const between = betweenRows();
  const fileBase = first && last ? `forecast-pnl-performance-${first}-to-${last}${dept === ALL_DEPARTMENTS ? '' : `-${dept}`}` : 'forecast-pnl-performance';

  return (
    <>
      <ReportHeaderActions>
        <ReportExports sheet={sheet} fileBase={fileBase} />
      </ReportHeaderActions>
      {choices.length > 1 && (
        <div className={f.bar} role="toolbar" aria-label="Forecast department">
          <span className={f.barLabel}>Department</span>
          <Segmented label="Department" value={dept} onChange={setDept} options={choices} />
          <span className={f.hint}>
            {dept === ALL_DEPARTMENTS ? 'The company: the departments added up.' : 'Its part of every line, and what the departments charge each other.'}
          </span>
        </div>
      )}
      {months.length === 0 && (
        <p className={f.empty}>No fair starts from {monthName(range.from)} to {monthName(range.to)}, and no month is on the grid.</p>
      )}
      {months.length > 0 && (
        <div className={f.card}>
          <div className={f.scroll}>
            <table className={f.table} aria-label={deptLabel ? `Forecast P&L, Performance, ${deptLabel}` : 'Forecast P&L, Performance'}>
              <thead>
                <tr>
                  <th className={`${f.name} ${f.nameHead}`} rowSpan={2}>Account</th>
                  {months.map((m) => <th key={m} colSpan={2} className={f.th}>{monthName(m)}</th>)}
                </tr>
                <tr>
                  {months.map((m) => (
                    <Fragment key={m}>
                      <th className={f.sub}>RM</th>
                      <th className={f.sub}>% sales</th>
                    </Fragment>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr data-row="fairs-count" className={f.row}>
                  <td className={f.name}>Fairs starting in the month</td>
                  {months.map((m) => <td key={m} colSpan={2} className={f.cell} title={fairsCountTitle(m)}>{fairsCount(m)}</td>)}
                </tr>
                {blocks.map((b) => {
                  const fl = fairLinesOf(b.key);
                  const after = afterOf(b.key);
                  return (
                    <Fragment key={b.key}>
                      <tr data-row={`block:${b.key}`} className={f.blockRow}><td colSpan={colSpan} className={f.name}>{b.title}</td></tr>
                      {fl.length > 0 && (
                        <tr data-row={`fairs:${b.key}`} className={f.catRow}>
                          <td className={f.name} style={{ paddingLeft: pad(1) }}>{FAIRS_LABEL}</td>
                          {amountCells(`fairs:${b.key}`, (m) => fairsTotal(m, fl))}
                        </tr>
                      )}
                      {fl.map((l) => (
                        <tr key={l.key} data-row={`fair:${l.key}`} className={f.row}>
                          <td className={f.name} style={{ paddingLeft: pad(2) }} title={standInTitle(l, standIns)}>{l.label}</td>
                          {amountCells(`fair:${l.key}`, (m) => fairAmount(m, l.key))}
                        </tr>
                      ))}
                      {financeRows(b).map((r) => (r.kind === 'category' ? (
                        <tr key={r.id} data-row={r.id} className={f.catRow}>
                          <td className={f.name} style={{ paddingLeft: pad(r.depth) }}>{r.label}</td>
                          {amountCells(r.id, (m) => amountOf(m, r.codes))}
                        </tr>
                      ) : (
                        <tr key={r.id} data-row={r.id} className={f.row}>
                          <td className={f.name} style={{ paddingLeft: pad(r.depth, 18) }}>{r.account.code} · {r.account.name}</td>
                          {amountCells(r.id, (m) => lineOf(m, r.account.code)?.amountSen ?? 0, false, (m) => isAverage(m, r.account.code))}
                        </tr>
                      )))}
                      {figureRows(b.key).map((x) => (
                        <tr key={x.id} data-row={`fig:${x.id}`} className={f.row}>
                          <td className={f.name} style={{ paddingLeft: pad(1, 18) }}>{x.label}</td>
                          {amountCells(`fig:${x.id}`, (m) => figureOf(m, x.id), false, () => true)}
                        </tr>
                      ))}
                      <tr data-row={`total:${b.key}`} className={f.totalRow}>
                        <td className={f.name}>{`TOTAL ${b.title.toUpperCase()}`}</td>
                        {amountCells(`total:${b.key}`, (m) => blockTotal(b.key, m))}
                      </tr>
                      {b.key === 'expenses' && between.length > 0 && (
                        <>
                          <tr data-row="block:between" className={f.blockRow}><td colSpan={colSpan} className={f.name}>{BETWEEN_LABEL}</td></tr>
                          {between.map((x) => (
                            <tr key={x.id} data-row={`between:${x.id}`} className={f.row}>
                              <td className={f.name} style={{ paddingLeft: pad(1, 18) }}>{betweenLabel(x)}</td>
                              {amountCells(`between:${x.id}`, (m) => betweenOf(m, x.id), false, () => x.averaged)}
                            </tr>
                          ))}
                          <tr data-row="total:between" className={f.totalRow}>
                            <td className={f.name}>{`TOTAL ${BETWEEN_LABEL.toUpperCase()}`}</td>
                            {amountCells('total:between', (m) => views[m]?.totals.betweenSen ?? 0)}
                          </tr>
                        </>
                      )}
                      {after && (
                        <tr data-row={after.id} className={f.strongRow}>
                          <td className={f.name}>{after.label}</td>
                          {amountCells(after.id, after.sen, true)}
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className={f.note}>{note}</div>
        </div>
      )}
    </>
  );
}
