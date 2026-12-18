import { Fragment, type ReactElement } from 'react';
import { useStatementWidths, type WidthGroup } from './reports/statementWidths';
import f from './reports/Forecast.module.css';

/** A month's % column, fixed; a month dragged wider or narrower moves its RM column. */
export const PCT_COLUMN_PX = 72;

/** The Forecast grid's columns as the other P&Ls' (owner 2026-12-18: header 要可以 movable，像其他的pNL一样): the Account
 *  column's and a month's right edge dragged wider or narrower, every month alike, kept per view and per browser; a
 *  double-click puts that edge back, Reset column widths all of them. */
export function useForecastColumns(view: string) {
  const w = useStatementWidths(view);
  const handle = (group: WidthGroup): ReactElement => (
    <span
      className={f.handle}
      role="separator"
      aria-orientation="vertical"
      title="Drag to resize · double-click to reset"
      onMouseDown={(e) => w.startResize(group, e)}
      onDoubleClick={() => w.reset(group)}
    />
  );
  const month = w.widths.period;
  const colgroup = (months: readonly string[]): ReactElement => (
    <colgroup>
      <col style={w.widths.acc ? { width: `${w.widths.acc}px` } : undefined} />
      {months.map((m) => (
        <Fragment key={m}>
          <col data-col={`${m} RM`} style={month ? { width: `${Math.max(month - PCT_COLUMN_PX, 0)}px` } : undefined} />
          <col style={{ width: `${PCT_COLUMN_PX}px` }} />
        </Fragment>
      ))}
    </colgroup>
  );
  const reset = w.custom
    ? <button type="button" className={f.resetLink} onClick={w.resetAll}>Reset column widths</button>
    : null;
  return { handle, colgroup, reset, tableClass: [f.table, f.grid, w.widths.acc ? f.gridSized : ''].join(' ') };
}

/** The Forecast grid's columns for the view on screen (one hook for both views, so neither forgets the other's). */
export type ForecastColumns = ReturnType<typeof useForecastColumns>;
