import type { ParcelList } from '../vendor/scm/lib/courier-parcels';
import { NO_TEST_PARCEL, TEST_PROBLEMS, TEST_STEPS, useCourierTest } from '../vendor/scm/lib/courier-test';

const BAR = { border: '1px dashed var(--hz-dk-accent, #a16a2e)', borderRadius: 12, background: 'var(--hz-dk-warning-bg, #f6eedb)', color: 'var(--hz-dk-warning-text, #7a4f1f)', padding: '11px 12px', marginBottom: 12, fontSize: 12.5 } as const;

/** The phone twin of pages/scm-v2/CourierTestBar.tsx. */
export function MobileCourierTestBar({ list }: { list: ParcelList | undefined }) {
  const t = useCourierTest(list);
  const none = t.parcels.length === 0;
  return (
    <section aria-label="Test tools" style={BAR}>
      <div style={{ fontWeight: 700, marginBottom: 8 }}>Test tools, on this test site only</div>
      <label className="fld"><span className="fld-l">Pretend SPX says this parcel</span>
        <select className="fld-i" aria-label="Parcel" disabled={none} value={t.doId} onChange={(e) => t.pickParcel(e.target.value)}>
          {none && <option value="">{NO_TEST_PARCEL}</option>}
          {t.parcels.map((p) => <option key={p.doId} value={p.doId}>{p.label}</option>)}
        </select></label>
      <label className="fld" style={{ marginTop: 8 }}><span className="fld-l">Is</span>
        <select className="fld-i" aria-label="Status" value={t.status} onChange={(e) => t.pickStatus(e.target.value)}>
          <optgroup label="Progress">{TEST_STEPS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</optgroup>
          <optgroup label="Problems">{TEST_PROBLEMS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</optgroup>
        </select></label>
      <button type="button" className="btn" style={{ marginTop: 10, width: '100%' }} disabled={none || t.sending} onClick={t.send}>{t.sending ? 'Sending...' : 'Send'}</button>
      {t.sent && <div role="status" style={{ marginTop: 8 }}><b>Test message sent for {t.sent.doNumber}: {t.sent.label}.</b> The status here changes in a few seconds.</div>}
    </section>
  );
}
