import type { CSSProperties } from 'react';
import { fmtDateTime } from '@2990s/shared';
import { PhoneInput } from '../vendor/scm/components/PhoneInput';
import { PostageAddressFields } from '../vendor/scm/components/PostageAddressFields';
import { serviceConfirm } from '../vendor/scm/lib/dialog-service';
import { madeAlready, UPDATE_SAVE, UPDATE_SENT, replyHeading, updateTitle, useAddressUpdate } from '../vendor/scm/lib/postage-address-update';
import { Alert, Sheet } from './MobileSpxOrders';

const MUTED: CSSProperties = { fontSize: 12, color: 'var(--mut)' };
const WORDS: CSSProperties = { marginTop: 4, border: '1px solid var(--line)', borderRadius: 12, background: 'var(--card)', padding: '11px 12px', fontSize: 13, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
const WIDE: CSSProperties = { gridColumn: '1 / -1' };

/** Update delivery address on a phone: the twin of pages/scm-v2/UpdateAddressDrawer.tsx. */
export function MobileUpdateAddress({ soNumber, onClose }: { soNumber: string; onClose: () => void }) {
  const panel = useAddressUpdate(soNumber, onClose);
  const { so, at, busy, problem } = panel;
  const off = busy || !so || so.addressLocked !== null || so.refusal !== null;
  const stuck = busy || !so || problem !== null;
  const close = async () => {
    if (busy) return;
    if (panel.changed && !await serviceConfirm({ title: 'Close without saving?', body: 'The address you corrected will be lost.', confirmLabel: 'Close' })) return;
    onClose();
  };
  return (
    <Sheet title={updateTitle(soNumber)} onClose={() => void close()} footer={
      <button type="button" className="btn" style={{ width: '100%', border: 0, ...(stuck ? { opacity: 0.5 } : {}) }} disabled={stuck} onClick={() => void panel.save()}>{busy ? 'Saving...' : UPDATE_SAVE}</button>
    }>
      <div style={{ display: 'grid', gap: 10 }}>
        {panel.error && <Alert><b>Not confirmed yet.</b> {panel.error}</Alert>}
        {panel.loadError && <Alert><b>The SO could not be loaded.</b> {panel.loadError} <button type="button" style={{ background: 'none', border: 0, padding: 0, color: 'var(--teal)', fontWeight: 700 }} onClick={panel.retry}>Try again</button></Alert>}
        {!so && !panel.loadError && <div style={MUTED}>Loading the SO...</div>}
        {so && at && <>
          <Alert><b>{replyHeading(so.reply)}</b> {so.reply?.problem}</Alert>
          {so.reply && <div>
            <div style={MUTED}>{UPDATE_SENT}, {fmtDateTime(so.reply.at)}</div>
            <div data-testid="customer-words" style={WORDS}>{so.reply.words || '-'}</div>
          </div>}
          {madeAlready(so) && <Alert>{madeAlready(so)}</Alert>}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <label className="fld" style={WIDE}><span className="fld-l">Recipient name</span>
              <input className="fld-i" maxLength={200} value={at.name} disabled={off} onChange={(e) => panel.edit({ name: e.target.value })} /></label>
            <label className="fld" style={WIDE}><span className="fld-l">Phone</span>
              <PhoneInput className="fld-i" value={at.phone} disabled={off} onChange={(phone) => panel.edit({ phone })} /></label>
            <PostageAddressFields at={at} disabled={off} onChange={panel.edit} classes={{ field: 'fld', label: 'fld-l', input: 'fld-i' }} />
          </div>
          {problem && <Alert>{problem}</Alert>}
          {panel.note && <div style={MUTED}>{panel.note}</div>}
          <div style={MUTED}>{panel.hint}</div>
        </>}
      </div>
    </Sheet>
  );
}
