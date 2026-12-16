import { memo, useState } from 'react';
import type { ForecastCell, TypedAs } from '../../vendor/shared/forecast-pnl';
import { ASK_A_NUMBER, typedCell, type BoxKind } from './forecastPerformanceView';
import f from './reports/Forecast.module.css';

export type TypeFigure = (month: string, line: string, name: string, cell: ForecastCell | null) => void;

/** One figure of the Forecast's Performance view, to type over. Enter or leaving the box saves it, emptied takes the
 *  typed figure off, Esc puts it back; what is no number stays, in red. Memoed on plain props: typing in one box
 *  redraws only the boxes whose figure it moves. */
export const ForecastTypedBox = memo(function ForecastTypedBox({ month, line, name, kind, income, amountSen, bp, typed, rest, empty, averaged, title, onType, onBad }: {
  month: string; line: string; name: string; kind: BoxKind; income: boolean;
  amountSen: number; bp: number | null; typed: TypedAs | null;
  rest: string; empty: string; averaged: boolean; title: string;
  onType: TypeFigure;
  onBad: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const show = (t: string | null) => { setText(t); setBad(false); };
  const leave = () => {
    if (text === null) return;
    const cell = typedCell(kind, text, rest, { amountSen, bp, typed }, income);
    if (cell === 'bad') { setBad(true); onBad(); return; }
    show(null);
    if (cell !== undefined) onType(month, line, name, cell);
  };
  const look = bad ? f.typeBad : typed === kind || typed === 'mixed' ? f.typeOn : averaged ? f.avgCell : '';
  return (
    <input
      type="text" inputMode="decimal" aria-label={`${month} ${name} ${kind}`} aria-invalid={bad} title={bad ? ASK_A_NUMBER : title}
      className={`${f.box} ${f.boxOpen} ${kind === 'percent' ? f.pctBox : ''} ${look}`}
      value={text ?? rest} placeholder={empty}
      onClick={(e) => { if (text === null) e.currentTarget.select(); }}
      onChange={(e) => show(e.target.value)}
      onBlur={leave}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') show(null); }}
    />
  );
});
