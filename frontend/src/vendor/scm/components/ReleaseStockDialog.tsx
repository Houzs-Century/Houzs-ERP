import { LORRY_WARNING, lockedForWords, releaseWords, useReleaseStock, type PostageLock } from '../lib/postage-locks';
import { sos } from '../lib/postage-convert';
import { itemsText } from '../lib/spx-parcels';
import { CenteredModal } from './Modal';

const BTN = 'min-h-[44px] rounded-md px-4 text-[13px] font-semibold disabled:opacity-50 sm:min-h-[40px]';
const PLAIN = `${BTN} border border-border bg-surface text-ink`;
const RED = 'text-[12.5px] leading-relaxed text-err';

const lockedText = (l: PostageLock): string => [itemsText(l.items), l.lockedDays === null ? null : l.lockedDays === 0 ? 'locked today' : `locked ${lockedForWords(l)}`].filter(Boolean).join(', ');

/** Asks before the stock of these SOs is released, then says which SOs stayed locked and why. Desktop and phone (a bottom sheet there). */
export function ReleaseStockDialog({ locks, onClose, onDone }: { locks: readonly PostageLock[]; onClose: () => void; onDone: () => void }) {
  const { busy, error, refused, release } = useReleaseStock(locks, onDone);
  const shown = refused ? locks.filter((l) => refused.has(l.soNumber)) : locks;
  const close = () => { if (!busy) (refused ? onDone : onClose)(); };
  return (
    <CenteredModal width="100%" onClose={close} title={refused ? `${sos(shown.length)} not released` : `Release the stock of ${sos(locks.length)}?`}>
      <div className="space-y-4 sm:w-[488px]">
      {error && <div role="alert" className={RED}><b>The release was not confirmed.</b> {error} Check the list before you try again.</div>}
      {refused && locks.length > shown.length && <div role="status" className="text-[12.5px] font-semibold text-synced">{sos(locks.length - shown.length)} released.</div>}
      <div className="max-h-[40vh] space-y-2 overflow-y-auto">
        {shown.map((l) => (
          <section key={l.soNumber} aria-label={l.soNumber} className="rounded-lg border border-border bg-surface px-3 py-2 text-[13px] text-ink">
            <span className="font-mono font-semibold text-primary">{l.soNumber}</span> {l.customerName}
            <div className="mt-0.5 text-[11.5px] text-ink-muted">{lockedText(l)}</div>
            {!refused && l.withLorry && <div className="mt-1 text-[12px] font-semibold text-warning-text">{LORRY_WARNING}</div>}
            {refused && <div role="alert" className={`mt-1 ${RED}`}>{refused.get(l.soNumber)}</div>}
          </section>
        ))}
      </div>
      {!refused && <ul className="m-0 list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-ink">{releaseWords(locks.length).map((w) => <li key={w}>{w}</li>)}</ul>}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className={PLAIN} disabled={busy} onClick={close}>{refused ? 'Close' : 'Keep locked'}</button>
        {!refused && <button type="button" className={`${BTN} bg-primary text-white`} disabled={busy} onClick={() => void release()}>{busy ? 'Releasing...' : 'Release stock'}</button>}
      </div>
      </div>
    </CenteredModal>
  );
}
