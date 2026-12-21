import { Fragment, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { Segmented } from './reports/reportParts';
import { ALL_DEPARTMENTS, BETWEEN_LABEL, betweenRows, betweenSen, pctOfSales, type MonthView } from './forecastPerformanceView';
import f from './reports/Forecast.module.css';

type Choice = { value: string; label: string };

/** The department either forecast view shows, named by the address (`fdept`) so it stays from one view to the other; All
 *  departments when the address names none on offer. `asked`: the address names one, on offer or not. */
export function useForecastDepartment(choices: readonly Choice[]): { dept: string; label: string | null; asked: boolean; choose: (v: string) => void } {
  const [params, setParams] = useSearchParams();
  const asked = params.get('fdept');
  const named = choices.find((c) => c.value === asked && c.value !== ALL_DEPARTMENTS);
  const choose = (v: string) => setParams((cur) => {
    const next = new URLSearchParams(cur);
    if (v === ALL_DEPARTMENTS) next.delete('fdept'); else next.set('fdept', v);
    return next;
  }, { replace: true });
  return { dept: named?.value ?? ALL_DEPARTMENTS, label: named?.label ?? null, asked: asked !== null && asked !== ALL_DEPARTMENTS, choose };
}

/** The Department bar of both forecast views; `ownLine`: its words on a line of their own. */
export function ForecastDepartmentBar({ dept, choices, onChange, hint, ownLine, children }: {
  dept: string; choices: readonly Choice[]; onChange: (v: string) => void; hint: string; ownLine: boolean; children?: ReactNode;
}) {
  return (
    <div className={f.bar} role="toolbar" aria-label="Forecast department">
      <span className={f.barLabel}>Department</span>
      <Segmented label="Department" value={dept} onChange={onChange} options={choices} />
      {children}
      <span className={`${f.hint} ${ownLine ? f.hintLine : ''}`}>{hint}</span>
    </div>
  );
}

/** Each month's figure of a row nobody types on, with its % of the month's sales. `strong`: a profit, in red below zero;
 *  `averaged`: what a 3-month average, in grey, says on hover (null: it is none). */
export function ForecastFigures({ months, sen, salesOf, strong, averaged }: {
  months: readonly string[]; sen: (m: string) => number; salesOf: (m: string) => number; strong: boolean; averaged: string | null;
}) {
  return (
    <>
      {months.map((m) => {
        const v = sen(m);
        const avg = averaged !== null && v !== 0;
        return (
          <Fragment key={m}>
            <td className={`${f.cell} ${v < 0 && strong ? f.loss : ''} ${avg ? f.avgCell : ''}`} title={avg ? averaged : undefined}>{fmtSenPlain(v)}</td>
            <td className={f.pctCell}>{pctOfSales(v, salesOf(m))}</td>
          </Fragment>
        );
      })}
    </>
  );
}

/** A department's charges with the others, over its profit before tax; nothing where there are none. */
export function ForecastBetween({ months, views, averaged }: {
  months: readonly string[]; views: Readonly<Record<string, Pick<MonthView, 'salesSen' | 'between' | 'totals'> | undefined>>; averaged: string;
}) {
  const rows = betweenRows(months.map((m) => views[m]));
  if (rows.length === 0) return null;
  const salesOf = (m: string): number => views[m]?.salesSen ?? 0;
  return (
    <>
      <tr data-row="block:between" className={f.blockRow}><td colSpan={1 + months.length * 2} className={f.name}>{BETWEEN_LABEL}</td></tr>
      {rows.map((x) => (
        <tr key={x.id} data-row={`between:${x.id}`} className={f.row}>
          <td className={f.name} style={{ paddingLeft: 30 }}>{x.label}</td>
          <ForecastFigures months={months} sen={(m) => betweenSen(views[m], x.id)} salesOf={salesOf} strong={false} averaged={x.averaged ? averaged : null} />
        </tr>
      ))}
      <tr data-row="total:between" className={f.totalRow}>
        <td className={f.name}>{`TOTAL ${BETWEEN_LABEL.toUpperCase()}`}</td>
        <ForecastFigures months={months} sen={(m) => views[m]?.totals.betweenSen ?? 0} salesOf={salesOf} strong={false} averaged={null} />
      </tr>
    </>
  );
}
