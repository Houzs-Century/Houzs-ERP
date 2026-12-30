import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { fmtSen } from '@2990s/shared';
import { cn } from '../../lib/utils';
import { COURIER_EMPTY, parcelPlace, parcelWeight, shipTo, type Parcel } from '../../vendor/scm/lib/courier-parcels';
import { BOOKING_TOO_LONG, bookingWords, correctOnDo, draftResult, ordersWord, type Booking, type ReadyTab } from '../../vendor/scm/lib/courier-booking';
import { MOVE_BACK, useMoveBack } from '../../vendor/scm/lib/postage-convert';
import { ADDRESS_TO_UPDATE, itemsText, readyAddress, shipToReady, valueOf, type ReadySo } from '../../vendor/scm/lib/spx-parcels';
import { UPDATE_ADDRESS } from '../../vendor/scm/lib/postage-address-update';
import { UpdateAddressDrawer } from './UpdateAddressDrawer';
import { CreateSpxOrders, RedBox, RetrySpxOrders } from './SpxOrderDrawers';
import { primaryBtn, secondaryBtn } from './fleet/ui';

const TH = 'whitespace-nowrap border-b-2 border-border bg-surface-dim px-3 py-2 text-left text-[11.5px] font-semibold leading-tight text-ink';
const TD = 'border-b border-border-subtle px-3 py-2 align-middle text-[13px] leading-tight text-ink';
const LINK = 'whitespace-nowrap font-mono font-semibold text-primary hover:underline';
const PILL = 'inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wider';
const SMALL = 'mt-0.5 text-[11.5px] text-ink-muted';
const COLUMNS = ['Address Status', 'SO No.', 'Customer', 'Ship to', 'Items', 'Value', 'SPX Result'];

const SoLink = ({ soNumber }: { soNumber: string }) => <Link to={`/scm/sales-orders/${encodeURIComponent(soNumber)}`} className={LINK}>{soNumber}</Link>;

/** What a booking did, parcel by parcel. It stays above the list until staff close it. */
export function BookingResultBox({ booking }: { booking: Booking }) {
  const { job, error, running, tooLong } = booking;
  if (job === null && error === null && !running) return null;
  if (error) return <RedBox><b>The booking result could not be loaded.</b> {error.message} <button type="button" className="font-semibold underline" onClick={booking.clear}>Close</button></RedBox>;
  const { booked, failed, problems, notes, unfinished } = bookingWords(job);
  const tone = running ? 'border-primary/30 bg-primary-soft text-primary-ink' : failed > 0 ? 'border-err/30 bg-err/5 text-err' : 'border-synced/30 bg-synced/10 text-synced';
  return (
    <div role="status" className={cn('rounded-md border px-3 py-2 text-[12.5px] leading-relaxed', tone)}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <b>{running ? 'Booking SPX...' : `${ordersWord(booked)} created${failed > 0 ? `, ${failed} failed` : ''}.`}</b>
          {running && ` ${booked + failed} done so far. You can leave this page, the booking goes on.`}
          {tooLong && <div className="font-semibold text-err">{BOOKING_TOO_LONG}</div>}
        </div>
        {unfinished.length > 0 && <button type="button" className={secondaryBtn} disabled={booking.busy} onClick={() => booking.tryAgainNow(unfinished)}>Try again now</button>}
        {!running && <button type="button" className={secondaryBtn} onClick={booking.clear}>Close</button>}
      </div>
      {[...problems, ...notes].length > 0 && <ul className="mt-1 list-disc pl-5">{[...problems, ...notes].map((p) => <li key={p.doId}><b className="font-mono">{p.name}</b>: {p.text}</li>)}</ul>}
    </div>
  );
}

const TONE = { green: 'bg-synced/10 text-synced', amber: 'bg-warning-bg text-warning-text', red: 'bg-err/10 text-err' };
const ROW = { red: 'bg-err/5', ticked: 'bg-primary-soft', plain: 'bg-surface hover:bg-surface-dim' };
const Row = ({ look, box, cells }: { look: keyof typeof ROW; box: ReactNode; cells: ReactNode[] }) => (
  <tr data-testid="ready-row" className={ROW[look]}>
    <td className={cn(TD, 'w-9')}>{box}</td>{cells.map((c, i) => <td key={COLUMNS[i]} className={TD}>{c}</td>)}
  </tr>
);

/** "Address confirmed": SOs to make parcels from, and draft postage DOs that still need an SPX order. */
export function SpxReadyTab({ tab, search, booking, canBook, canMoveBack }: { tab: ReadyTab; search: string; booking: Booking; canBook: boolean; canMoveBack: boolean }) {
  const { moveBack, moving } = useMoveBack();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [creating, setCreating] = useState<readonly ReadySo[] | null>(null);
  const [updating, setUpdating] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<readonly Parcel[] | null>(null);
  const { sos, drafts, all, loading, failures, addressUpdates } = tab;
  const selected = all.filter((s) => ticked.has(s.soNumber));
  const shown = sos.filter((s) => s.problem === null).map((s) => s.soNumber);
  const allShown = shown.length > 0 && shown.every((n) => ticked.has(n));
  const tick = (numbers: readonly string[], on: boolean) => setTicked((was) => new Set(on ? [...was, ...numbers] : [...was].filter((n) => !numbers.includes(n))));
  const empty = sos.length === 0 && drafts.length === 0;
  return (
    <>
      {failures.map((f) => <RedBox key={f.what}><b>{f.what}</b> {f.reason} <button type="button" className="font-semibold underline" onClick={f.again}>Try again</button></RedBox>)}
      {addressUpdates.map((u) => (
        <RedBox key={u.soNumber}>
          <b>{ADDRESS_TO_UPDATE}: <SoLink soNumber={u.soNumber} /> {u.customerName}.</b> The customer replied after {u.doNumbers.join(', ')} {u.doNumbers.length === 1 ? 'was' : 'were'} made.
          {canMoveBack && <> <button type="button" className="font-semibold underline" aria-label={`${UPDATE_ADDRESS} of ${u.soNumber}, DO made`} onClick={() => setUpdating(u.soNumber)}>{UPDATE_ADDRESS}</button></>}
          <div className="mt-1 whitespace-pre-wrap break-words text-ink">{u.words}</div>
        </RedBox>
      ))}
      {canBook && drafts.length > 1 && (
        <div className="flex items-center gap-3 text-[12.5px] text-ink-secondary">
          <span>{drafts.length} draft postage DOs have no SPX order.</span>
          <button type="button" className={secondaryBtn} disabled={booking.busy} onClick={() => setRetrying(drafts.slice(0, 100))}>Retry all</button>
        </div>
      )}
      <div className="overflow-x-auto rounded-lg border border-border bg-surface shadow-stone">
        <table className="w-full border-separate border-spacing-0">
          <thead><tr>
            <th className={TH}>{canBook && <input type="checkbox" aria-label="Select all" disabled={shown.length === 0} checked={allShown} onChange={() => tick(shown, !allShown)} />}</th>
            {COLUMNS.map((c) => <th key={c} className={TH}>{c}</th>)}
          </tr></thead>
          <tbody>
            {drafts.map((p) => (
              <Row key={p.doId} look={p.needsAttention ? 'red' : 'plain'} box={null} cells={[
                <span className={cn(PILL, 'bg-surface-dim text-ink-secondary')}>Draft postage DO</span>,
                p.soNumbers.length > 0 ? p.soNumbers.map((n) => <div key={n}><SoLink soNumber={n} /></div>) : '-',
                <span className="whitespace-nowrap font-medium">{p.customerName}</span>,
                shipTo(p),
                <><Link to={`/scm/delivery-orders/${p.doId}`} className={LINK}>{p.doNumber}</Link><div className={SMALL}>{[parcelPlace(p), parcelWeight(p).text].filter((t) => t !== null && t !== '-').join(', ')}</div></>,
                '-',
                <div className="flex items-center gap-2">
                  <span className={cn('w-[190px] text-[12px]', p.lastError ? 'text-err' : 'text-ink-muted')}>{draftResult(p, booking.busy)}{canBook && correctOnDo(p) && <span className="block text-ink-muted">{correctOnDo(p)}</span>}</span>
                  {canBook && <button type="button" className={secondaryBtn} aria-label={`Retry ${p.doNumber}`} disabled={booking.busy} onClick={() => setRetrying([p])}>Retry</button>}
                </div>,
              ]} />
            ))}
            {sos.map((s) => (
              <Row key={s.soNumber} look={s.problem === null && ticked.has(s.soNumber) ? 'ticked' : 'plain'}
                box={canBook && <input type="checkbox" aria-label={`Select ${s.soNumber}`} disabled={s.problem !== null} checked={s.problem === null && ticked.has(s.soNumber)} onChange={(e) => tick([s.soNumber], e.target.checked)} />}
                cells={[
                  <>
                    <span className={cn(PILL, TONE[readyAddress(s).tone])}>{readyAddress(s).label}</span>
                    {canMoveBack && s.addressStatus === 'TO_UPDATE' && <button type="button" className={cn(secondaryBtn, 'mt-1 block')} aria-label={`${UPDATE_ADDRESS} of ${s.soNumber}`} onClick={() => setUpdating(s.soNumber)}>{UPDATE_ADDRESS}</button>}
                    {canMoveBack && <button type="button" className="mt-1 block text-[11.5px] font-semibold text-ink-secondary underline disabled:opacity-50" aria-label={`Move ${s.soNumber} back`} disabled={moving !== null || booking.busy} onClick={() => void moveBack(s.soNumber)}>{MOVE_BACK}</button>}
                  </>,
                  <SoLink soNumber={s.soNumber} />,
                  <div className="whitespace-nowrap"><div className="font-medium">{s.customerName}</div><div className={SMALL}>{s.phone}</div></div>,
                  shipToReady(s),
                  <>{s.lines.length} item{s.lines.length === 1 ? '' : 's'}<div className={SMALL}>{itemsText(s.lines)}</div></>,
                  <span className="whitespace-nowrap">{fmtSen(valueOf(s.lines))}</span>,
                  s.problem ? <span className="block w-[220px] text-[12px] text-err">{s.problem}</span> : '-',
                ]} />
            ))}
            {empty && (
              <tr><td colSpan={COLUMNS.length + 1} className="px-3 py-10 text-center text-[13px] text-ink-muted">
                {loading ? 'Loading SOs...' : failures.length > 0 ? 'The list is not complete.' : search ? 'Nothing matches this search.' : COURIER_EMPTY.ready}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      {selected.length > 0 && (
        <div className="sticky bottom-4 z-20 mx-auto flex w-fit items-center gap-4 rounded-lg border border-border bg-surface px-4 py-2.5 shadow-slab">
          <span className="text-[13px] font-semibold text-ink">{selected.length} selected</span>
          <button type="button" className={primaryBtn} disabled={booking.busy} onClick={() => setCreating(selected)}>Create SPX Orders ({selected.length})</button>
          <button type="button" className="text-[12.5px] font-semibold text-ink-secondary underline" onClick={() => setTicked(new Set())}>Clear</button>
        </div>
      )}
      {creating && <CreateSpxOrders sos={creating} booking={booking} onClose={() => setCreating(null)} onCreated={() => { setCreating(null); setTicked(new Set()); }} />}
      {updating && <UpdateAddressDrawer soNumber={updating} onClose={() => setUpdating(null)} />}
      {retrying && <RetrySpxOrders parcels={retrying} booking={booking} onClose={() => setRetrying(null)} />}
    </>
  );
}
