import { useState } from 'react';
import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { useLeaveGuard } from '../../hooks/useLeaveGuard';
import { isAmountCell, type ForecastCell } from '../../vendor/shared/forecast-pnl';
import { ASK_A_NUMBER, readBox, typedPct, type BoxKind } from './forecastPerformanceView';
import { unsigned } from './forecastPrinted';
import { fmtPctBeside } from './reports/FinanceGrid';
import f from './reports/Forecast.module.css';

const written = (kind: BoxKind, n: number): string => (kind === 'amount' ? fmtSenPlain(n) : typedPct(n));
const inPlace = (kind: BoxKind, n: number): string => (kind === 'amount' ? fmtSenPlain(n) : fmtPctBeside(n / 100));

/** One box of the Forecast P&L's Actual: `typed` in it, else in its place the figure it `shows` — in grey what the other box
 *  implies, dark (`counts`) one nobody typed. Enter or leaving it keeps what is typed, emptied takes it off, Esc puts it
 *  back; what is no number, a % below zero, or a % where only an amount goes (`amountOnly`), is the page's to keep
 *  (`unread`, useUnread) and stays in red. On a line that prints turned round (`turned`, forecastPrinted.ts) what is typed is
 *  its amount, in brackets or not. The page asks before it is left while the box is being typed in. */
export function ForecastGridBox({ kind, typed, shows, counts, amountOnly, turned, label, cellKey, title, unread, onType, onUnread }: {
  kind: BoxKind; typed: number | null; shows: number | null; counts: boolean; amountOnly: boolean; turned: boolean;
  label: string; cellKey: string; title: string | null; unread: string | null;
  onType: (cell: ForecastCell | null) => void;
  onUnread: (box: string, text: string | null) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  useLeaveGuard(text !== null, null);
  const bad = text === null && unread !== null;
  const rest = typed === null ? '' : written(kind, typed);
  const was = typed !== null && turned ? 0 - typed : typed;
  const refused = (cell: ForecastCell): boolean => !isAmountCell(cell) && (amountOnly || cell.bp < 0);
  const unchanged = (cell: ForecastCell): boolean => (isAmountCell(cell) ? kind === 'amount' && cell.amtSen === was : kind === 'percent' && cell.bp === was);
  const putBack = () => { setText(null); if (unread !== null) onUnread(cellKey, null); };
  const leave = () => {
    if (text === null) return;
    const read = readBox(kind, text);
    const cell = turned && read !== null && read !== 'bad' ? unsigned(read) : read;
    if (cell === 'bad' || (cell && refused(cell))) { setText(null); onUnread(cellKey, text); return; }
    putBack();
    if (cell ? !unchanged(cell) : typed !== null) onType(cell);
  };
  const look = bad ? f.typeBad : typed !== null ? f.boxTyped : counts ? f.autoBox : '';
  return (
    <input
      type="text" inputMode="decimal" aria-label={label} aria-invalid={bad} data-cell={cellKey} title={bad ? ASK_A_NUMBER : title ?? undefined}
      className={`${f.box} ${f.boxOpen} ${kind === 'percent' ? f.pctBox : f.fill} ${look}`}
      value={text ?? unread ?? rest} placeholder={shows === null ? '' : inPlace(kind, shows)}
      onClick={(e) => { if (text === null) e.currentTarget.select(); }}
      onChange={(e) => setText(e.target.value)}
      onBlur={leave}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') putBack(); }}
    />
  );
}
