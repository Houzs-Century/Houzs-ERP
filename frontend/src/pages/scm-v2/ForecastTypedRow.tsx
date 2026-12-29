// ----------------------------------------------------------------------------
// ForecastTypedRow — what is the same wherever a figure is typed over on the
// Forecast P&L's Performance view, on the fairs' forecasts (owner 2026-12-15) or
// place by place (owner 2026-12-28): a line's row, its month a box for RM and one
// for %, or its print where nothing may be typed; and saving what is typed,
// asking first where departments have their own on the line
// (forecastReplaceAsk.ts).
// ----------------------------------------------------------------------------
import { useCallback, useEffect, useRef } from 'react';
import type { ForecastTyping } from '../../vendor/scm/lib/forecast-queries';
import { writeFailedAs } from '../../vendor/scm/lib/mutation-error';
import { ownOf, type ForecastDepartments, type TypedGrid } from '../../vendor/shared/forecast-pnl';
import type { useUnread } from './ForecastTools';
import { ForecastTypedBox, type TypeFigure } from './ForecastTypedBox';
import { ALL_DEPARTMENTS, boxText, pctOfSales, typedByDepartments, typingOf, type BoxKind, type ShownFigure } from './forecastPerformanceView';
import type { Printing } from './forecastPrinted';
import { useReplaceAsk } from './forecastReplaceAsk';
import { lineCells, type Scopes } from './forecastTable';
import type { GridRow } from './reports/FinanceGrid';
import { monthName } from './reports/statementColumns';
import f from './reports/Forecast.module.css';

/** Whether there is a figure to show: an amount, or what is typed, at zero too. */
export const hasFigure = (x: ShownFigure | undefined): x is ShownFigure => x !== undefined && (x.amountSen !== 0 || x.typed !== null);

/** The table a row is in: its columns and months, the % beside, how its lines print, and where what is typed goes. */
export type TypedTable = { scopes: Scopes; shown: readonly string[]; showPct: boolean; printing: Printing; unread: ReturnType<typeof useUnread>; onType: TypeFigure };
/** A line of it. `on`: the department its boxes type for; `typing`: whether it has any, `income`: for RM alone; `at`: its
    figure in a month as it prints, `base` what its % is of, `averaged` whether it is a 3-month average, `says` where it comes from;
    `pctSays`: what the % box says before that, null for nothing. */
export type TypedTableLine = {
  id: string; name: string; on: string; typing: boolean; income: boolean;
  at: (m: string) => ShownFigure | undefined; base: (m: string) => number; averaged: (m: string) => boolean;
  says: (m: string, x: ShownFigure) => string | null; pctSays: string | null; detail: GridRow['detail'];
};

export function typedRow({ scopes, shown, showPct, printing, unread, onType }: TypedTable, line: TypedTableLine): Omit<GridRow, 'id' | 'label'> {
  const { id, name, on, typing, income, at, base, averaged, says, pctSays, detail } = line;
  const turned = printing.turned(id);
  return {
    ...lineCells(scopes, (m) => at(m)?.amountSen ?? 0, base, (m) => {
      const x = at(m);
      const sen = hasFigure(x) ? x.amountSen : null;
      const avg = hasFigure(x) && x.typed === null && averaged(m);
      const title = hasFigure(x) ? says(m, x) : null;
      const look = x?.typed ? 'typed' as const : avg ? 'average' as const : null;
      if (!typing) return { sen, look, title, boxes: null };
      const box = (kind: BoxKind) => {
        const cellKey = `performance ${m} ${id} ${on} ${kind}`;
        return (
          <ForecastTypedBox cellKey={cellKey} on={on} month={m} line={id} name={name} kind={kind} income={income} turned={turned} amountSen={x?.amountSen ?? 0} bp={x?.bp ?? null} typed={x?.typed ?? null}
            rest={boxText(kind, x, base(m))} averaged={avg} title={[monthName(m), kind === 'percent' ? pctSays : null, title].filter(Boolean).join('. ')} unread={ownOf(unread.unread, cellKey) ?? null}
            onType={onType} onUnread={unread.keep} />
        );
      };
      return {
        sen, look, title: null,
        boxes: <>{box('amount')}{showPct && (income ? <span className={f.share}>{sen === null ? '' : pctOfSales(sen, base(m))}</span> : box('percent'))}</>,
      };
    }),
    zeroShows: shown.some((m) => { const x = at(m); return x?.amountSen === 0 && x.typed !== null; }),
    detail,
  };
}

/** Saves what is typed and says so, or which and why not; asks first where departments' own figures on the line would go, each
    as the line prints. Stays the same between draws, for the boxes' sake. */
export function useTypeOver(
  depts: ForecastDepartments | null, typed: TypedGrid | undefined, printing: Printing, type: (change: ForecastTyping) => Promise<void>, say: (text: string) => void,
): TypeFigure {
  const now = useRef({ depts, typed, printing });
  useEffect(() => { now.current = { depts, typed, printing }; });
  const ask = useReplaceAsk();
  return useCallback<TypeFigure>((on, month, line, name, cell) => {
    const { depts: split, typed: before, printing: prints } = now.current;
    if (!split || !before) return;
    const theirs = on === ALL_DEPARTMENTS ? prints.cells(line, typedByDepartments(split, before, month, line)) : {};
    ask({ line: name, month, theirs, columns: split.columns, by: cell && prints.cell(line, cell) }, () => {
      const figure = `${name}, ${monthName(month)}`;
      void type(typingOf(split, now.current.typed ?? before, on, month, line, cell)).then(
        () => say(cell ? `${figure}: saved` : `${figure}: back to the system's figure`),
        writeFailedAs(`${figure} was not saved`),
      );
    });
  }, [ask, type, say]);
}
