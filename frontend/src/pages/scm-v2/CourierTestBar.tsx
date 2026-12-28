import { FlaskConical } from 'lucide-react';
import type { ParcelList } from '../../vendor/scm/lib/courier-parcels';
import { NO_TEST_PARCEL, TEST_PROBLEMS, TEST_STEPS, useCourierTest } from '../../vendor/scm/lib/courier-test';
import { primaryBtn } from './fleet/ui';

const SELECT = 'h-9 max-w-full rounded-md border border-border bg-surface px-2 text-[13px] text-ink outline-none focus:border-primary disabled:opacity-60';

/** On the test site only: a tester says what SPX would say about a parcel. */
export function CourierTestBar({ list }: { list: ParcelList | undefined }) {
  const t = useCourierTest(list);
  const none = t.parcels.length === 0;
  return (
    <section aria-label="Test tools" className="rounded-lg border border-dashed border-warning-text/60 bg-warning-bg px-4 py-3">
      <div className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-warning-text"><FlaskConical size={14} />Test tools, on this test site only</div>
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink">
        <span>Pretend SPX says</span>
        <select aria-label="Parcel" className={SELECT} disabled={none} value={t.doId} onChange={(e) => t.pickParcel(e.target.value)}>
          {none && <option value="">{NO_TEST_PARCEL}</option>}
          {t.parcels.map((p) => <option key={p.doId} value={p.doId}>{p.label}</option>)}
        </select>
        <span>is</span>
        <select aria-label="Status" className={SELECT} value={t.status} onChange={(e) => t.pickStatus(e.target.value)}>
          <optgroup label="Progress">{TEST_STEPS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</optgroup>
          <optgroup label="Problems">{TEST_PROBLEMS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</optgroup>
        </select>
        <button type="button" className={primaryBtn} disabled={none || t.sending} onClick={t.send}>{t.sending ? 'Sending...' : 'Send'}</button>
      </div>
      {t.sent && <div role="status" className="mt-2 text-[12.5px] text-warning-text"><b>Test message sent for {t.sent.doNumber}: {t.sent.label}.</b> The status here changes in a few seconds.</div>}
    </section>
  );
}
