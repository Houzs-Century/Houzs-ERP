import { SoAddressLines } from '../../components/SoAddressLines';
import { serviceConfirm } from '../../vendor/scm/lib/dialog-service';
import { BY_AMENDMENT, CONVERT_HINT, convertButton, convertWords, useConvertPanel, type ConvertPanel, type ConvertSo } from '../../vendor/scm/lib/postage-convert';
import { itemsText } from '../../vendor/scm/lib/spx-parcels';
import { cn } from '../../lib/utils';
import { Drawer, RedBox } from './SpxOrderDrawers';
import { primaryBtn, secondaryBtn } from './fleet/ui';

const LABEL = 'text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted';
const INPUT = 'mt-1 block h-9 w-full rounded-md border border-border bg-surface px-2.5 text-[13px] text-ink outline-none focus:border-primary disabled:bg-surface-dim disabled:text-ink-secondary';
const PILL = 'inline-flex rounded-full bg-warning-bg px-2.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-warning-text';

function AddressCard({ so, panel }: { so: ConvertSo; panel: ConvertPanel }) {
  const at = panel.addressOf(so);
  const why = so.refusal ?? panel.failed.get(so.soNumber) ?? so.problem;
  const locked = panel.busy || so.addressLocked !== null || panel.waiting.has(so.soNumber);
  return (
    <section aria-label={so.soNumber} className={cn('rounded-lg border bg-surface p-4', so.refusal ? 'border-err/30' : 'border-border')}>
      <div className="flex flex-wrap items-center gap-2"><span className="font-mono text-[13px] font-semibold text-ink">{so.soNumber}</span><b className="text-[14px] text-ink">{so.customerName}</b></div>
      <div className="mt-1 text-[12.5px] text-ink-secondary">{[so.phone, itemsText(so.items)].filter(Boolean).join(' - ')}</div>
      {!so.refusal && (
        <div className="mt-3 grid grid-cols-2 gap-3 border-t border-border-subtle pt-3">
          <SoAddressLines lines={[at.address1, at.address2, '', '']} town={at} disabled={locked} style={{ gridColumn: '1 / -1' }} fieldClassName="block" labelClassName={LABEL} inputClassName={() => INPUT}
            onChange={(line, v) => (line <= 2 ? panel.edit(so, line === 1 ? { address1: v } : { address2: v }) : undefined)} />
          <label><span className={LABEL}>Postcode</span><input className={INPUT} inputMode="numeric" autoComplete="houzs-no-autofill" maxLength={10} disabled={locked} value={at.postcode} onChange={(e) => panel.edit(so, { postcode: e.target.value })} /></label>
          <label><span className={LABEL}>City</span><input className={INPUT} autoComplete="houzs-no-autofill" maxLength={100} disabled={locked} value={at.city} onChange={(e) => panel.edit(so, { city: e.target.value })} /></label>
          <label className="col-span-2"><span className={LABEL}>State</span>
            <select className={INPUT} disabled={locked} value={at.state} onChange={(e) => panel.edit(so, { state: e.target.value })}>{[...new Set([at.state, ...panel.states])].map((s) => <option key={s}>{s}</option>)}</select></label>
          <div className="col-span-2"><span className={PILL}>Address not confirmed by customer</span></div>
          {(so.addressLocked ?? (so.byAmendment ? BY_AMENDMENT : null)) && <div className="col-span-2 text-[12px] text-ink-muted">{so.addressLocked ?? BY_AMENDMENT}</div>}
        </div>
      )}
      {why && <div role="alert" className="mt-3 border-t border-border-subtle pt-3 text-[12.5px] text-err"><b>Not converted.</b> {why}</div>}
    </section>
  );
}

/** Convert to postage: check the address of each SO, then send them to Courier Shipment without the customer's reply. */
export function ConvertToPostageDrawer({ soNumbers, onClose, onDone }: { soNumbers: readonly string[]; onClose: () => void; onDone: () => void }) {
  const panel = useConvertPanel(soNumbers, onDone);
  const { list, gone, going, held, loading, busy } = panel;
  const close = async () => {
    if (busy) return;
    if (panel.changed && !await serviceConfirm({ title: 'Close without converting?', body: 'The addresses you corrected will be lost.', confirmLabel: 'Close' })) return;
    onClose();
  };
  return (
    <Drawer title="Convert to postage" onClose={() => void close()} footer={<>
      <button type="button" className={secondaryBtn} disabled={busy} onClick={() => void close()}>{panel.converted > 0 ? 'Close' : 'Cancel'}</button>
      <button type="button" className={primaryBtn} disabled={busy || loading || going === 0} onClick={() => void panel.convert()}>{busy ? 'Converting...' : convertButton(going)}</button>
    </>}>
      <div className={LABEL}>No message is sent to the customer</div>
      {panel.converted > 0 && <div role="status" className="rounded-md border border-synced/30 bg-synced/10 px-3 py-2 text-[12.5px] font-semibold text-synced">{panel.converted} converted. The SOs below were not.</div>}
      {panel.error && <RedBox><b>The SOs were not converted.</b> {panel.error}</RedBox>}
      {panel.loadError && <RedBox><b>The SOs could not be checked.</b> {panel.loadError} <button type="button" className="font-semibold underline" onClick={panel.retry}>Try again</button></RedBox>}
      {loading && list.length === 0 && <p className="text-[12.5px] text-ink-muted">Checking the SOs...</p>}
      {list.length > 0 && (
        <div className="rounded-md border border-warning-text/30 bg-warning-bg px-3 py-2 text-[12.5px] leading-relaxed text-warning-text">
          <b>The customer has not confirmed these addresses.</b> The address is taken from the SO. Check it and correct it here if needed: the correction is saved on the SO. {convertWords(going, held)}
        </div>
      )}
      {[...list].sort((a, b) => Number(a.refusal !== null) - Number(b.refusal !== null)).map((s) => <AddressCard key={s.soNumber} so={s} panel={panel} />)}
      {gone.length > 0 && <RedBox>{gone.join(', ')}: not in Postage Planning any more.</RedBox>}
      {list.length > 0 && <p className="text-[12px] text-ink-muted">{CONVERT_HINT}</p>}
    </Drawer>
  );
}
