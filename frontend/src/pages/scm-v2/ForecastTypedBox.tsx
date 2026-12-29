import { memo, useState } from 'react';
import { useLeaveGuard } from '../../hooks/useLeaveGuard';
import type { ForecastCell, TypedAs } from '../../vendor/shared/forecast-pnl';
import { ASK_A_NUMBER, typedCell, type BoxKind } from './forecastPerformanceView';
import f from './reports/Forecast.module.css';

/** Types a figure over: `on`, the department it is typed for, or All departments. */
export type TypeFigure = (on: string, month: string, line: string, name: string, cell: ForecastCell | null) => void;

/** One figure of the Forecast's Performance view, to type over. Enter or leaving the box saves it, emptied takes the
 *  typed figure off, Esc puts it back; what is no number is the page's to keep (`unread`, useUnread) and stays in red.
 *  `turned`: the line prints turned round, and what is typed is its amount, in brackets or not (forecastPrinted.ts).
 *  The page asks before it is left while the box is being typed in.
 *  Memoed on plain props: typing in one box redraws only the boxes whose figure it moves. */
export const ForecastTypedBox = memo(function ForecastTypedBox({ cellKey, on, month, line, name, kind, income, turned, amountSen, bp, typed, rest, averaged, title, unread, onType, onUnread }: {
  cellKey: string; on: string; month: string; line: string; name: string; kind: BoxKind; income: boolean; turned: boolean;
  amountSen: number; bp: number | null; typed: TypedAs | null;
  rest: string; averaged: boolean; title: string; unread: string | null;
  onType: TypeFigure;
  onUnread: (box: string, text: string | null) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  useLeaveGuard(text !== null, null);
  const bad = text === null && unread !== null;
  const putBack = () => { setText(null); if (unread !== null) onUnread(cellKey, null); };
  const leave = () => {
    if (text === null) return;
    const cell = typedCell(kind, text, rest, { amountSen, bp, typed }, { income, turned });
    if (cell === 'bad') { setText(null); onUnread(cellKey, text); return; }
    putBack();
    if (cell !== undefined) onType(on, month, line, name, cell);
  };
  const look = bad ? f.typeBad : typed === kind || typed === 'mixed' ? f.typeOn : averaged ? f.averaged : '';
  return (
    <input
      type="text" inputMode="decimal" aria-label={`${month} ${name} ${kind}`} aria-invalid={bad} data-cell={cellKey} title={bad ? ASK_A_NUMBER : title}
      className={`${f.box} ${f.boxOpen} ${kind === 'percent' ? f.pctBox : f.fill} ${look}`}
      value={text ?? unread ?? rest}
      onClick={(e) => { if (text === null) e.currentTarget.select(); }}
      onChange={(e) => setText(e.target.value)}
      onBlur={leave}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') putBack(); }}
    />
  );
});
