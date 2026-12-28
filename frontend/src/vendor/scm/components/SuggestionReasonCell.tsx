import { useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { fmtDate } from '@2990s/shared';
import { Button } from '../../../components/Button';
import type { DayRoomView } from '../lib/delivery-day-room';
import { Modal } from './Modal';
import { blockedText, suggestionReason, type DeliverySuggestion } from '../lib/suggest-delivery-date';

const linkBtn: CSSProperties = {
  border: 'none', background: 'none', padding: 'var(--pick-opt-pad, 4px 0)', cursor: 'pointer', textAlign: 'left',
  color: 'var(--c-ink)', textDecoration: 'underline dotted', textUnderlineOffset: 3, font: 'inherit',
};
const grid: CSSProperties = { display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: 'var(--space-2) var(--space-4)', margin: 0 };
const term: CSSProperties = { color: 'var(--fg-muted)', fontWeight: 600 };
const note: CSSProperties = { margin: 0, color: 'var(--fg-muted)' };
const dd: CSSProperties = { margin: 0 };
const andMore = (list: readonly string[]) => (list.length > 0 ? ` (${list.join(', ')})` : '');

const roomLine = (v: DayRoomView): string => [
  v.setsCap == null ? `${v.setsUsed} sets booked` : `${v.setsUsed} of ${v.setsCap} sets booked before this order`,
  `${v.lorriesOut} of ${v.lorriesTotal} lorries can go out`,
  ...(v.lorriesOff.length > 0 ? [`lorry off the road${andMore(v.lorriesOff)}`] : []),
  ...(v.driversOff.length > 0 ? [`driver on leave${andMore(v.driversOff)}`] : []),
].join('; ');

const ROOM_NOT_CHECKED = {
  transporter: 'Not checked: no own lorry serves this warehouse, so a transporter carries it',
  no: 'Not checked: lorry room, locked days and leave could not be read. Look at the day before you set it',
};

/** The Reason cell: a few words, and a click opens the inputs behind the suggested date.
 *  `onAccept` saves the date as the order's Delivery Date; null where the date cannot be saved. */
export function SuggestionReasonCell({ soDocNo, suggestion, onAccept }: { soDocNo: string; suggestion: DeliverySuggestion; onAccept: ((date: string) => void) | null }) {
  const [open, setOpen] = useState(false);
  const s = suggestion;
  const late = s.daysLate == null ? '' : s.daysLate === 0 ? ' (today)' : ` (passed ${s.daysLate} days ago)`;
  const lateOn = (from: DeliverySuggestion['aimFrom']) => (s.aimFrom === from ? late : '');
  return (
    <>
      <button type="button" style={linkBtn} onClick={() => setOpen(true)} aria-haspopup="dialog">{suggestionReason(s)}</button>
      {open && createPortal(
        <Modal title={`Suggested delivery date: ${soDocNo}`} ariaLabel={`Why this date for ${soDocNo}`} width="min(600px, 100%)" onClose={() => setOpen(false)}>
          <dl style={grid}>
            <dt style={term}>Suggested date</dt><dd style={{ ...dd, fontWeight: 700 }}>{s.date ? fmtDate(s.date) : 'None yet'}</dd>
            <dt style={term}>Reason</dt><dd style={dd}>{suggestionReason(s)}</dd>
            <dt style={term}>Customer expects</dt>
            <dd style={dd}>
              {s.expiry ? `${fmtDate(s.expiry)}${lateOn('expiry')}` : 'Not set'}<br />
              <span style={note}>The Sales Exemption Expiry Date, taken as the date the customer expects delivery.</span>
            </dd>
            {s.deliverBy && <><dt style={term}>Deliver Before</dt><dd style={dd}>{fmtDate(s.deliverBy)}{lateOn('deliver_by')}</dd></>}
            <dt style={term}>Stock</dt><dd style={dd}>{s.kind === 'stock_not_ready' ? 'Not ready: main items are not all allocated, so no date is suggested' : 'Ready'}</dd>
            <dt style={term}>Region</dt><dd style={dd}>{s.region}{s.date ? `: ${s.regionLoad} other job${s.regionLoad === 1 ? '' : 's'} on ${fmtDate(s.date)}` : ''}</dd>
            {s.sets != null && <><dt style={term}>This order</dt><dd style={dd}>{s.sets} set{s.sets === 1 ? '' : 's'}</dd></>}
            {s.date && <><dt style={term}>Lorry room</dt><dd style={dd}>{s.roomChecked === 'yes' && s.room ? roomLine(s.room) : ROOM_NOT_CHECKED[s.roomChecked === 'transporter' ? 'transporter' : 'no']}</dd></>}
            {s.blocked && <><dt style={term}>Day not used</dt><dd style={dd}>{blockedText(s.blocked)}{s.blocked.view ? `: ${roomLine(s.blocked.view)}` : ''}{s.passedOver > 0 && <><br />{s.passedOver} other nearer day{s.passedOver === 1 ? '' : 's'} could not be used either (full, locked or no lorry).</>}</dd></>}
          </dl>
          {onAccept && s.date && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-3)' }}>
              <Button variant="primary" onClick={() => { setOpen(false); if (s.date) onAccept(s.date); }}>Accept {fmtDate(s.date)}</Button>
              <span style={note}>Saves it as the Delivery Date. No message is sent.</span>
            </div>
          )}
          <div>
            <strong>How the date is picked</strong>
            <ol style={{ margin: 'var(--space-2) 0 0', paddingLeft: 'var(--space-5)' }}>
              <li>Aim for the exemption expiry, or Deliver Before if that is sooner. If it has passed or is not set, aim for tomorrow.</li>
              <li>Within 2 days of that aim (before it, or after it when aiming at tomorrow), join a day the region already has jobs on.</li>
              <li>Skip locked days, days with no lorry or driver, and days whose lorries are full. Then take the nearest free day: up to 7 days before the aim, then up to 30 days after it.</li>
              <li>Orders already dated, and suggestions for more overdue orders, take their room first. Each lorry is counted as one run a day. Service, transfer and project jobs are not counted.</li>
            </ol>
          </div>
          <p style={note}>A hint only: nothing is saved until you accept it or type a date in the Delivery Date column.</p>
        </Modal>,
        document.body,
      )}
    </>
  );
}
