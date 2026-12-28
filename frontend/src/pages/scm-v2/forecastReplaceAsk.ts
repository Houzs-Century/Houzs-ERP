// ----------------------------------------------------------------------------
// forecastReplaceAsk — the Forecast P&L asks before what is typed on All
// departments takes the place of figures single departments typed on the same
// line that month (owner 2026-12-23, asked 「在 All 填的数会盖掉部门自己填的数，
// 要先跳提醒吗？」: 「加提醒」). Actual and Performance ask alike, before the change
// is taken in: kept, all stays as it was.
// ----------------------------------------------------------------------------
import { useCallback, useState } from 'react';
import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { useDialog, type ConfirmOptions } from '../../hooks/useDialog';
import { useLeaveGuard } from '../../hooks/useLeaveGuard';
import { isAmountCell, ownOf, type ForecastCell, type TypedLine } from '../../vendor/shared/forecast-pnl';
import { typedPct } from './forecastPerformanceView';
import { monthName } from './reports/statementColumns';

/** A change on All departments: `theirs`, what single departments have typed on the line that month (none: nothing to ask);
    `by`, what takes its place — the figure typed, null for the box emptied, 'supplier' for one typed for a supplier of the line. */
export type Replacing = {
  line: string; month: string; theirs: TypedLine; columns: ReadonlyArray<{ key: string; label: string }>; by: ForecastCell | null | 'supplier';
};

const written = (c: ForecastCell): string => (isAmountCell(c) ? fmtSenPlain(c.amtSen) : typedPct(c.bp));
const becomes = (by: Replacing['by']): string => {
  if (by === null) return 'Emptying the box on All departments takes these off too.';
  if (by === 'supplier') return 'With a supplier typed, the line is its suppliers added up and these no longer count.';
  return `${written(by)} typed on All departments takes their place, shared out to the departments by their usual share.`;
};

/** The question, with each department's own figure in it. */
export function replaceQuestion({ line, month, theirs, columns, by }: Replacing): ConfirmOptions {
  const labels = new Map(columns.map((c) => [c.key, c.label] as const));
  const typed = [...new Set([...labels.keys(), ...Object.keys(theirs)])].flatMap((key) => {
    const cell = ownOf(theirs, key);
    return cell ? [`${labels.get(key) ?? key}: ${written(cell)}`] : [];
  });
  const verb = by === null ? 'Clear' : 'Replace';
  return {
    title: `${verb} the departments' own figures?`,
    message: [`${line}, ${monthName(month)}`, typed.join('\n'), becomes(by)].join('\n\n'),
    confirmLabel: `${verb} them`, cancelLabel: 'Keep theirs', danger: true, mustPick: true,
  };
}

/** Makes the change (`then`): at once where no department typed on the line, else once it is picked. The page is not left
    without asking meanwhile. */
export function useReplaceAsk(): (change: Replacing, then: () => void) => void {
  const { confirm } = useDialog();
  const [open, setOpen] = useState(0);
  useLeaveGuard(open > 0, null);
  return useCallback((change, then) => {
    if (Object.keys(change.theirs).length === 0) { then(); return; }
    setOpen((n) => n + 1);
    void confirm(replaceQuestion(change)).then((yes) => {
      setOpen((n) => n - 1);
      if (yes) then();
    });
  }, [confirm]);
}
