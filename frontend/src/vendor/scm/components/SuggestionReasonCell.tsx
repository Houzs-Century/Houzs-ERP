import { useState, type CSSProperties } from 'react';
import { fmtDate } from '@2990s/shared';
import { Modal } from './Modal';
import { suggestionReason, type DeliverySuggestion } from '../lib/suggest-delivery-date';

const linkBtn: CSSProperties = {
  border: 'none', background: 'none', padding: '4px 0', cursor: 'pointer', textAlign: 'left',
  color: 'var(--c-ink)', textDecoration: 'underline dotted', textUnderlineOffset: 3, font: 'inherit',
};
const grid: CSSProperties = { display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: 'var(--space-2) var(--space-4)', margin: 0 };
const term: CSSProperties = { color: 'var(--fg-muted)', fontWeight: 600 };
const note: CSSProperties = { margin: 0, color: 'var(--fg-muted)' };

/** The Reason cell: a few words, and a click opens the inputs behind the suggested date. */
export function SuggestionReasonCell({ soDocNo, suggestion }: { soDocNo: string; suggestion: DeliverySuggestion }) {
  const [open, setOpen] = useState(false);
  const s = suggestion;
  const expiry = s.expiry ? `${fmtDate(s.expiry)}${s.daysLate == null ? '' : s.daysLate === 0 ? ' (today)' : ` (passed ${s.daysLate} days ago)`}` : 'Not set';
  const cap = s.regionCap == null
    ? `No limit: ${s.region} has fewer than 5 delivery days in the last 30 days`
    : `${s.regionCap} orders a day: a normal busy day for ${s.region} (75th percentile of ${s.capDays} delivery days in the last 30 days)`;
  return (
    <>
      <button type="button" style={linkBtn} onClick={() => setOpen(true)} aria-haspopup="dialog">{suggestionReason(s)}</button>
      {open && (
        <Modal title={`Suggested delivery date: ${soDocNo}`} ariaLabel={`Why this date for ${soDocNo}`} width="min(560px, 100%)" onClose={() => setOpen(false)}>
          <dl style={grid}>
            <dt style={term}>Suggested date</dt><dd style={{ margin: 0, fontWeight: 700 }}>{s.date ? fmtDate(s.date) : 'None yet'}</dd>
            <dt style={term}>Reason</dt><dd style={{ margin: 0 }}>{suggestionReason(s)}</dd>
            <dt style={term}>Sales Exemption Expiry Date</dt><dd style={{ margin: 0 }}>{expiry}<br /><span style={note}>Taken as the date the customer expects delivery.</span></dd>
            <dt style={term}>Stock</dt><dd style={{ margin: 0 }}>{s.kind === 'stock_not_ready' ? 'Not ready: main items are not all allocated, so no date is suggested' : 'Ready'}</dd>
            <dt style={term}>Region</dt><dd style={{ margin: 0 }}>{s.region}{s.date ? `: ${s.regionLoad} order${s.regionLoad === 1 ? '' : 's'} already on ${fmtDate(s.date)}` : ''}</dd>
            <dt style={term}>Region day limit</dt><dd style={{ margin: 0 }}>{cap}{s.fullDay ? <><br />{fmtDate(s.fullDay)} was full, so the next day with room was picked.</> : null}</dd>
          </dl>
          <div>
            <strong>How the date is picked</strong>
            <ol style={{ margin: 'var(--space-2) 0 0', paddingLeft: 'var(--space-5)' }}>
              <li>Aim for the exemption expiry. If it has passed or is not set, aim for tomorrow.</li>
              <li>Within 2 days of that aim (before it when aiming at the expiry, after it when aiming at tomorrow), join a day the region already has orders on, if it still has room.</li>
              <li>Otherwise take the aim day, or the next day with room. Orders already dated and the suggestions for more overdue orders count toward each day.</li>
            </ol>
          </div>
          <p style={note}>A hint only: nothing is saved. Set the date in the Delivery Date column.</p>
        </Modal>
      )}
    </>
  );
}
