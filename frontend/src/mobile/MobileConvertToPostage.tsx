import type { CSSProperties } from 'react';
import { SoAddressLines } from '../components/SoAddressLines';
import { serviceConfirm } from '../vendor/scm/lib/dialog-service';
import { BY_AMENDMENT, CONVERT_HINT, convertButton, convertWords, useConvertPanel, type ConvertPanel, type ConvertSo } from '../vendor/scm/lib/postage-convert';
import { itemsText } from '../vendor/scm/lib/spx-parcels';
import { Alert, Sheet } from './MobileSpxOrders';

const MUTED: CSSProperties = { fontSize: 12, color: 'var(--mut)' };
const CARD: CSSProperties = { border: '1px solid var(--line)', borderRadius: 12, background: 'var(--card)', padding: '11px 12px' };
const AMBER: CSSProperties = { background: 'rgba(161,106,46,.1)', color: '#7a4f1f' };

function AddressCard({ so, panel }: { so: ConvertSo; panel: ConvertPanel }) {
  const at = panel.addressOf(so);
  const why = so.refusal ?? panel.failed.get(so.soNumber) ?? so.problem;
  const locked = panel.busy || so.addressLocked !== null || panel.waiting.has(so.soNumber);
  return (
    <section aria-label={so.soNumber} style={CARD}>
      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--teal)' }}>{so.soNumber}</div>
      <div style={{ fontSize: 14, fontWeight: 700 }}>{so.customerName}</div>
      <div style={MUTED}>{[so.phone, itemsText(so.items)].filter(Boolean).join(' - ')}</div>
      {!so.refusal && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 10 }}>
          <SoAddressLines lines={[at.address1, at.address2, '', '']} town={at} disabled={locked} style={{ gridColumn: '1 / -1' }} fieldClassName="fld" labelClassName="fld-l" inputClassName={() => 'fld-i'}
            onChange={(line, v) => (line <= 2 ? panel.edit(so, line === 1 ? { address1: v } : { address2: v }) : undefined)} />
          <label className="fld"><span className="fld-l">Postcode</span><input className="fld-i" inputMode="numeric" autoComplete="houzs-no-autofill" maxLength={10} disabled={locked} value={at.postcode} onChange={(e) => panel.edit(so, { postcode: e.target.value })} /></label>
          <label className="fld"><span className="fld-l">City</span><input className="fld-i" autoComplete="houzs-no-autofill" maxLength={100} disabled={locked} value={at.city} onChange={(e) => panel.edit(so, { city: e.target.value })} /></label>
          <label className="fld" style={{ gridColumn: '1 / -1' }}><span className="fld-l">State</span>
            <select className="fld-i" disabled={locked} value={at.state} onChange={(e) => panel.edit(so, { state: e.target.value })}>{[...new Set([at.state, ...panel.states])].map((s) => <option key={s}>{s}</option>)}</select></label>
          <span style={{ ...AMBER, gridColumn: '1 / -1', justifySelf: 'start', fontSize: 11, fontWeight: 700, borderRadius: 999, padding: '2px 8px' }}>Address not confirmed by customer</span>
          {(so.addressLocked ?? (so.byAmendment ? BY_AMENDMENT : null)) && <div style={{ ...MUTED, gridColumn: '1 / -1' }}>{so.addressLocked ?? BY_AMENDMENT}</div>}
        </div>
      )}
      {why && <div role="alert" style={{ fontSize: 12.5, color: 'var(--red, #b8331f)', marginTop: 8 }}><b>Not converted.</b> {why}</div>}
    </section>
  );
}

/** Convert to postage on a phone: the twin of pages/scm-v2/ConvertToPostageDrawer.tsx. */
export function MobileConvertToPostage({ soNumbers, onClose, onDone }: { soNumbers: readonly string[]; onClose: () => void; onDone: () => void }) {
  const panel = useConvertPanel(soNumbers, onDone);
  const { list, gone, going, held, loading, busy } = panel;
  const off = busy || loading || going === 0;
  const close = async () => {
    if (busy) return;
    if (panel.changed && !await serviceConfirm({ title: 'Close without converting?', body: 'The addresses you corrected will be lost.', confirmLabel: 'Close' })) return;
    onClose();
  };
  return (
    <Sheet title="Convert to postage" onClose={() => void close()} footer={
      <button type="button" className="btn" style={{ width: '100%', border: 0, ...(off ? { opacity: 0.5 } : {}) }} disabled={off} onClick={() => void panel.convert()}>{busy ? 'Converting...' : convertButton(going)}</button>
    }>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={MUTED}>No message is sent to the customer.</div>
        {panel.converted > 0 && <div role="status" style={{ ...CARD, fontSize: 12.5, fontWeight: 600, color: '#11564e' }}>{panel.converted} converted. The SOs below were not.</div>}
        {panel.error && <Alert><b>The SOs were not converted.</b> {panel.error}</Alert>}
        {panel.loadError && <Alert><b>The SOs could not be checked.</b> {panel.loadError} <button type="button" style={{ background: 'none', border: 0, padding: 0, color: 'var(--teal)', fontWeight: 700 }} onClick={panel.retry}>Try again</button></Alert>}
        {loading && list.length === 0 && <div style={MUTED}>Checking the SOs...</div>}
        {list.length > 0 && <div style={{ ...CARD, ...AMBER, fontSize: 12.5, lineHeight: 1.5 }}><b>The customer has not confirmed these addresses.</b> The address is taken from the SO. Check it and correct it here if needed: the correction is saved on the SO. {convertWords(going, held)}</div>}
        {[...list].sort((a, b) => Number(a.refusal !== null) - Number(b.refusal !== null)).map((s) => <AddressCard key={s.soNumber} so={s} panel={panel} />)}
        {gone.length > 0 && <Alert>{gone.join(', ')}: not in Postage Planning any more.</Alert>}
        {list.length > 0 && <div style={MUTED}>{CONVERT_HINT}</div>}
      </div>
    </Sheet>
  );
}
