import { fmtDateTime } from '@2990s/shared';
import { PhoneInput } from '../../vendor/scm/components/PhoneInput';
import { PostageAddressFields } from '../../vendor/scm/components/PostageAddressFields';
import { serviceConfirm } from '../../vendor/scm/lib/dialog-service';
import { madeAlready, UPDATE_SAVE, UPDATE_SENT, replyHeading, updateTitle, useAddressUpdate } from '../../vendor/scm/lib/postage-address-update';
import { Drawer, RedBox } from './SpxOrderDrawers';
import { primaryBtn, secondaryBtn } from './fleet/ui';

const LABEL = 'text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted';
const INPUT = 'mt-1 block h-9 w-full rounded-md border border-border bg-surface px-2.5 text-[13px] text-ink outline-none focus:border-primary disabled:bg-surface-dim disabled:text-ink-secondary';

/** Correct the address of an SO whose customer's reply could not be used, then mark it confirmed. */
export function UpdateAddressDrawer({ soNumber, onClose }: { soNumber: string; onClose: () => void }) {
  const panel = useAddressUpdate(soNumber, onClose);
  const { so, at, busy, problem } = panel;
  const off = busy || !so || so.addressLocked !== null || so.refusal !== null;
  const close = async () => {
    if (busy) return;
    if (panel.changed && !await serviceConfirm({ title: 'Close without saving?', body: 'The address you corrected will be lost.', confirmLabel: 'Close' })) return;
    onClose();
  };
  return (
    <Drawer title={updateTitle(soNumber)} onClose={() => void close()} footer={<>
      <button type="button" className={secondaryBtn} disabled={busy} onClick={() => void close()}>Cancel</button>
      <button type="button" className={primaryBtn} disabled={busy || !so || problem !== null} onClick={() => void panel.save()}>{busy ? 'Saving...' : UPDATE_SAVE}</button>
    </>}>
      {panel.error && <RedBox><b>Not confirmed yet.</b> {panel.error}</RedBox>}
      {panel.loadError && <RedBox><b>The SO could not be loaded.</b> {panel.loadError} <button type="button" className="font-semibold underline" onClick={panel.retry}>Try again</button></RedBox>}
      {!so && !panel.loadError && <p className="text-[12.5px] text-ink-muted">Loading the SO...</p>}
      {so && at && <>
        <RedBox><b>{replyHeading(so.reply)}</b> {so.reply?.problem}</RedBox>
        {so.reply && <div>
          <div className={LABEL}>{UPDATE_SENT}, {fmtDateTime(so.reply.at)}</div>
          <div data-testid="customer-words" className="mt-1 whitespace-pre-wrap break-words rounded-lg border border-border bg-surface-dim p-3 text-[13px] text-ink">{so.reply.words || '-'}</div>
        </div>}
        {madeAlready(so) && <RedBox>{madeAlready(so)}</RedBox>}
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className={LABEL}>Recipient name</span>
            <input className={INPUT} maxLength={200} value={at.name} disabled={off} onChange={(e) => panel.edit({ name: e.target.value })} /></label>
          <label className="block"><span className={LABEL}>Phone</span>
            <PhoneInput className={INPUT} value={at.phone} disabled={off} onChange={(phone) => panel.edit({ phone })} /></label>
          <PostageAddressFields at={at} disabled={off} onChange={panel.edit} classes={{ field: 'block', label: LABEL, input: INPUT }} />
        </div>
        {problem && <div role="alert" className="text-[12.5px] text-err">{problem}</div>}
        {panel.note && <p className="text-[12px] text-ink-muted">{panel.note}</p>}
        <p className="text-[12px] text-ink-muted">{panel.hint}</p>
      </>}
    </Drawer>
  );
}
