import { useState, type CSSProperties } from 'react';
import { useEscapeLayer } from '../../../lib/escapeStack';
import { CheckedAddress, parseAddressCheck, type AddressCheck } from '../lib/address-check';
import { useConvertConfirmedSo, type ConvertNeedsAddress } from '../lib/delivery-planning-queries';

const backdrop: CSSProperties = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.28)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2990, padding: 'var(--space-4)',
};
const card: CSSProperties = {
  background: 'var(--c-paper)', border: '1px solid var(--line-strong)', borderRadius: 'var(--radius-xl)',
  boxShadow: 'var(--shadow-3)', width: 'min(700px, 95vw)', maxHeight: '90vh', overflowY: 'auto', padding: 'var(--space-5)',
  fontFamily: 'var(--font-sans)', fontSize: 'var(--fs-13)', color: 'var(--c-ink)', lineHeight: 1.5,
};
const title: CSSProperties = { fontFamily: 'var(--font-title)', fontWeight: 700, fontSize: 'var(--fs-18, 18px)', margin: '0 0 var(--space-2)' };
const list: CSSProperties = { background: 'var(--c-cream, #fff)', border: '1px solid var(--line)', borderRadius: 'var(--radius-md)', padding: '0 var(--space-3)', margin: 'var(--space-3) 0' };
const rowStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)', padding: 'var(--space-3) 0' };
const btn: CSSProperties = {
  fontFamily: 'var(--font-button)', fontSize: 'var(--fs-12)', fontWeight: 700, padding: 'var(--space-2) var(--space-3)',
  borderRadius: 'var(--radius-md)', cursor: 'pointer', textDecoration: 'none', whiteSpace: 'nowrap',
  border: '1px solid var(--line-strong)', background: 'var(--c-paper)', color: 'var(--c-ink)',
};
const primary: CSSProperties = { ...btn, border: '1px solid var(--c-orange)', background: 'var(--c-orange)', color: '#fff' };

const soHref = (docNo: string, companyId: number | null): string =>
  `/scm/sales-orders/${encodeURIComponent(docNo)}?edit=1${companyId ? `&company=${companyId}` : ''}`;

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The orders a Delivery Planning convert left out until staff look at the address, one answer each (owner 2026-12-24). */
export function AddressCheckListDialog({ created, rows, onClose }: { created: number; rows: ConvertNeedsAddress[]; onClose: () => void }) {
  useEscapeLayer(onClose, true);
  const convert = useConvertConfirmedSo();
  const [done, setDone] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [latest, setLatest] = useState<Record<string, AddressCheck>>({});
  const run = async (row: ConvertNeedsAddress) => {
    setFailed((f) => ({ ...f, [row.docNo]: '' }));
    try {
      const res = await convert.mutateAsync(row);
      setDone((d) => ({ ...d, [row.docNo]: res.doNumber }));
    } catch (e) {
      const now = parseAddressCheck((e as { body?: string } | null)?.body);
      if (now) {
        setLatest((l) => ({ ...l, [row.docNo]: now }));
        setFailed((f) => ({ ...f, [row.docNo]: 'The address on the order has changed. Check it again.' }));
        return;
      }
      setFailed((f) => ({ ...f, [row.docNo]: e instanceof Error ? e.message : 'Something went wrong.' }));
    }
  };
  const lead = created > 0 ? `${count(created, 'Delivery Order', 'Delivery Orders')} created, ` : '';
  return (
    <div style={backdrop} role="presentation">
      <div style={card} role="dialog" aria-modal="true" aria-label="Address check">
        <h2 style={title}>{lead}{count(rows.length, 'needs', 'need')} an address check</h2>
        The postcode in the address does not match the Postcode field, so no Delivery Order was created yet.
        <div style={list}>
          {rows.map((r) => ({ ...r, check: latest[r.docNo] ?? r.check })).map((row, i) => (
            <div key={row.docNo} style={i > 0 ? { ...rowStyle, borderTop: '1px solid var(--line)' } : rowStyle} data-testid="address-check-row">
              <div style={{ flex: '1 1 260px' }}>
                <b>{row.docNo}</b> <span style={{ opacity: 0.7 }}>Postcode field: {`${row.check.postcode} ${row.check.city}`.trim()}</span>
                <div><CheckedAddress check={row.check} /></div>
                {failed[row.docNo] && <div role="alert" style={{ color: 'var(--c-danger, var(--hz-dk-err, #c0392b))' }}>{failed[row.docNo]}</div>}
              </div>
              {done[row.docNo] ? <b>{done[row.docNo]} created</b> : (
                <>
                  <button type="button" style={btn} disabled={convert.isPending} onClick={() => void run(row)}>Address is correct, convert</button>
                  <a style={primary} href={soHref(row.docNo, row.check.companyId)} target="_blank" rel="opener">Open SO</a>
                </>
              )}
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}><button type="button" style={btn} onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
