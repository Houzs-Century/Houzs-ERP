import { useState } from 'react';
import { fmtMoneyAtRest } from '../../vendor/scm/components/MoneyInput';
import { isAmountCell, type ForecastCell } from '../../vendor/shared/forecast-pnl';
import { ASK_A_NUMBER, readBox, type BoxKind } from './forecastPerformanceView';
import { fmtBp } from './forecastActualView';
import f from './reports/Forecast.module.css';

const written = (kind: BoxKind, n: number): string => (kind === 'amount' ? fmtMoneyAtRest(n) : fmtBp(n));

/** One box of the Forecast P&L's Actual: `typed` in it, else in its place the figure it `shows` — in grey what the other box
 *  implies, dark (`counts`) one nobody typed. Enter or leaving it keeps what is typed, emptied takes it off, Esc puts it
 *  back; what is no number, a % below zero, or a % where only an amount goes (`amountOnly`), stays in red. */
export function ForecastGridBox({ kind, typed, shows, counts, amountOnly, label, cellKey, title, onType, onBad }: {
  kind: BoxKind; typed: number | null; shows: number | null; counts: boolean; amountOnly: boolean;
  label: string; cellKey: string; title: string | null;
  onType: (cell: ForecastCell | null) => void;
  onBad: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const show = (t: string | null) => { setText(t); setBad(false); };
  const rest = typed === null ? '' : written(kind, typed);
  const refused = (cell: ForecastCell): boolean => !isAmountCell(cell) && (amountOnly || cell.bp < 0);
  const unchanged = (cell: ForecastCell): boolean => (isAmountCell(cell) ? kind === 'amount' && cell.amtSen === typed : kind === 'percent' && cell.bp === typed);
  const leave = () => {
    if (text === null) return;
    const cell = readBox(kind, text);
    if (cell === 'bad' || (cell && refused(cell))) { setBad(true); onBad(); return; }
    show(null);
    if (cell ? !unchanged(cell) : typed !== null) onType(cell);
  };
  const look = bad ? f.typeBad : typed !== null ? f.boxTyped : counts ? f.autoBox : '';
  return (
    <input
      type="text" inputMode="decimal" aria-label={label} aria-invalid={bad} data-cell={cellKey} title={bad ? ASK_A_NUMBER : title ?? undefined}
      className={`${f.box} ${kind === 'percent' ? f.pctBox : ''} ${look}`}
      value={text ?? rest} placeholder={shows === null ? '' : written(kind, shows)}
      onClick={(e) => { if (text === null) e.currentTarget.select(); }}
      onChange={(e) => show(e.target.value)}
      onBlur={leave}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') show(null); }}
    />
  );
}
