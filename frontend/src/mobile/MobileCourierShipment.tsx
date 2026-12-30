import { useEffect, useState } from 'react';
import { fmtDateTime } from '@2990s/shared';
import { useDebouncedSearchTerm } from '../hooks/useServerSearch';
import {
  COURIER_EMPTY, COURIER_TABS, PICKUP_FAILED_HELP, PICKUP_LATE_HELP, PICKUP_LATE_TITLE, SO_NUMBERS_INCOMPLETE, lateBy, otherSos, pageCount, parcelFee, parcelIsRed, parcelPill, parcelPlace,
  parcelsWord, parcelWeight, shipTo, slotText, useCourierParcels, type CourierTab, type Parcel, type ParcelTone, type SalesOrderParcels,
} from '../vendor/scm/lib/courier-parcels';
import { canFinishNow, useBooking, useReadyTab, type Booking } from '../vendor/scm/lib/courier-booking';
import { canTickParcel, usePrintLabels } from '../vendor/scm/lib/courier-labels';
import { useParcelTicks, type ParcelTicks } from '../vendor/scm/lib/courier-ticks';
import { MARK_PICKED_UP } from '../vendor/scm/lib/courier-mark-picked-up';
import { MobileLabelResult, MobileMarkPickedUp, MobileParcelActionBar } from './MobileParcelActions';
import { isTestSite } from '../vendor/scm/lib/courier-test';
import { MobileCourierTestBar } from './MobileCourierTestBar';
import { MobileBookingResult, MobileSpxReady } from './MobileSpxOrders';
import './mobile.css';

const TONE: Record<ParcelTone, { background: string; color: string }> = {
  green: { background: 'rgba(22,105,95,.08)', color: '#11564e' },
  blue: { background: 'rgba(37,99,235,.08)', color: '#1d4ed8' },
  amber: { background: 'rgba(161,106,46,.1)', color: 'var(--hz-dk-warning-text, #7a4f1f)' },
  red: { background: 'rgba(184,51,31,.1)', color: '#b8331f' },
  grey: { background: 'rgba(34,31,32,.08)', color: '#5b6055' },
};
const RED = 'var(--red, #b8331f)';
const LINK = { background: 'none', border: 0, padding: 0, color: 'var(--teal)', fontWeight: 700, fontSize: 13, fontFamily: 'inherit' } as const;
const PANEL = { border: '1px solid var(--line)', borderRadius: 10, padding: 11, fontSize: 12, marginBottom: 12, background: 'var(--card)' } as const;

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : 'The parcels could not be loaded.');

function ParcelCard({ p, lateAsOf, soNumber, onOpenDo, booking, ticks, onMark }: { onMark: ((p: Parcel) => void) | null; lateAsOf: number | null; ticks: ParcelTicks | null; p: Parcel; soNumber: string | null; onOpenDo: (id: string) => void; booking: Booking | null }) {
  const pill = parcelPill(p);
  const fee = parcelFee(p);
  const weight = parcelWeight(p);
  const place = parcelPlace(p);
  const others = otherSos(p, soNumber);
  const facts: Array<[string, string, boolean]> = [
    ['Tracking No.', p.trackingNo ?? '-', false],
    ['Weight', weight.note ? `${weight.text} (${weight.note})` : weight.text, false],
    ['Pickup slot', slotText(p.pickupSlot), false],
    ...(lateAsOf === null ? [] : [['Late by', lateBy(p, lateAsOf), false] satisfies [string, string, boolean]]),
    ['Fee est. / charged', fee.note ? `${fee.text} (${fee.note})` : fee.text, fee.over],
  ];
  return (
    <div data-testid="m-parcel" style={{ borderTop: '1px solid var(--line)', padding: '10px 0', ...(parcelIsRed(p) ? { boxShadow: `inset 3px 0 0 ${RED}`, paddingLeft: 10 } : {}) }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {ticks && <input type="checkbox" style={{ width: 22, height: 22 }} aria-label={`Select ${p.doNumber}`} disabled={!ticks.canTick(p)} checked={ticks.allTicked([p])} onChange={() => ticks.toggle([p])} />}
        <button type="button" onClick={() => onOpenDo(p.doId)} style={{ ...LINK, minHeight: 32 }}>{p.doNumber}</button>
        <span style={{ fontSize: 11, fontWeight: 700, borderRadius: 999, padding: '2px 8px', ...TONE[pill.tone] }}>{pill.text}</span>
        {place && <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--mut)' }}>{place}</span>}
      </div>
      {p.statusAt && <div style={{ fontSize: 11.5, color: 'var(--mut)' }}>{fmtDateTime(p.statusAt)}</div>}
      {p.lastError && <div style={{ fontSize: 12.5, color: RED, margin: '4px 0' }}>{p.lastError.message}</div>}
      {booking && canFinishNow(p) && <button type="button" style={{ ...LINK, minHeight: 32 }} disabled={booking.busy} onClick={() => booking.tryAgainNow([p.doId])}>Try again now</button>}
      {others.length > 0 && <div style={{ fontSize: 12, color: 'var(--mut)' }}>With {others.join(', ')}</div>}
      <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '3px 12px', margin: '6px 0 0', fontSize: 12.5 }}>
        {facts.map(([label, value, red]) => (
          <div key={label} style={{ display: 'contents' }}>
            <dt style={{ color: 'var(--mut)' }}>{label}</dt>
            <dd style={{ margin: 0, textAlign: 'right', overflowWrap: 'anywhere', ...(red ? { color: RED } : {}) }}>{value}</dd>
          </div>
        ))}
      </dl>
      {onMark && lateAsOf !== null && p.canMarkPickedUp && <div style={{ textAlign: 'right' }}><button type="button" aria-label={`${MARK_PICKED_UP} ${p.doNumber}`} style={{ ...LINK, minHeight: 32, fontSize: 12, fontWeight: 400, color: 'var(--mut)', textDecoration: 'underline' }} onClick={() => onMark(p)}>{MARK_PICKED_UP}</button></div>}
    </div>
  );
}

function SoCard({ so, lateAsOf, onOpenSo, onOpenDo, booking, ticks, onMark }: { onMark: ((p: Parcel) => void) | null; lateAsOf: number | null; ticks: ParcelTicks | null; so: SalesOrderParcels; booking: Booking | null; onOpenSo: (docNo: string) => void; onOpenDo: (id: string) => void }) {
  const first = so.parcels[0]!;
  return (
    <section style={{ border: '1px solid var(--line)', borderRadius: 12, background: 'var(--card)', padding: '11px 12px 2px', marginBottom: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {so.soNumber ? <button type="button" onClick={() => onOpenSo(so.soNumber!)} style={{ ...LINK, minHeight: 32 }}>{so.soNumber}</button> : <span style={{ fontSize: 13 }}>No SO</span>}
        {so.parcels.length > 1 && <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--mut)' }}>{parcelsWord(so.parcels.length)}</span>}
      </div>
      <div style={{ fontSize: 14, fontWeight: 700 }}>{first.customerName}</div>
      <div style={{ fontSize: 12, color: 'var(--mut)', marginBottom: 8 }}>{shipTo(first)}</div>
      {so.parcels.map((p) => <ParcelCard key={p.doId} p={p} lateAsOf={lateAsOf} soNumber={so.soNumber} onOpenDo={onOpenDo} booking={booking} ticks={ticks} onMark={onMark} />)}
    </section>
  );
}

/** Courier Shipment on a phone: the twin of pages/scm-v2/CourierShipment.tsx, with the same list and words as cards. */
export function MobileCourierShipment({ tab, job, canBook, canMoveBack, onView, onBack, onOpenSo, onOpenDo }: {
  tab: CourierTab; job: string | null; canBook: boolean; canMoveBack: boolean; onView: (tab: CourierTab, job: string | null) => void; onBack: () => void; onOpenSo: (docNo: string) => void; onOpenDo: (id: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [marking, setMarking] = useState<Parcel | null>(null);
  const { requestTerm } = useDebouncedSearchTerm(search);
  const { list, counts, pageGone } = useCourierParcels({ tab, search: requestTerm, page });
  const { data } = list;
  const ticks = useParcelTicks(tab, data?.salesOrders.flatMap((s) => s.parcels) ?? [], canTickParcel);
  const printing = usePrintLabels(ticks.clear);
  const ready = useReadyTab(requestTerm);
  const booking = useBooking(job, (id) => onView(tab, id), () => { if (tab === 'ready') onView('created', job); });
  const count = (t: CourierTab) => (t === 'ready' ? ready.count : counts[t]);
  const pages = data ? pageCount(data) : 1;
  useEffect(() => { if (pageGone) setPage(1); }, [pageGone]);
  return (
    <div className="hz-m" style={{ position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--app-bg)' }}>
      <header className="hdr">
        <div className="hdr-row">
          <div>
            <button type="button" onClick={onBack} className="back" style={{ marginBottom: 4 }}><span className="chev">‹</span> Back</button>
            <div className="eyebrow">Delivery</div>
            <div className="scr-title">Courier Shipment</div>
          </div>
        </div>
        <div className="searchbar" style={{ marginTop: 10 }}>
          <input type="search" value={search} maxLength={100} aria-label="Search parcels" placeholder="Search SO / DO / tracking / customer"
            onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </div>
        <div className="chips" style={{ marginTop: 10 }}>
          {COURIER_TABS.map((t) => (
            <button key={t.value} type="button" aria-pressed={t.value === tab} className={t.value === tab ? 'chip on' : 'chip'} onClick={() => { onView(t.value, job); setPage(1); }}>
              {count(t.value) ? `${t.label} (${count(t.value)})` : t.label}
            </button>
          ))}
        </div>
      </header>
      <div className="scroll hz-scroll" style={{ padding: 14, paddingBottom: 40 }}>
        <MobileBookingResult booking={booking} />
        <MobileLabelResult printing={printing} />
        {canBook && tab !== 'ready' && isTestSite(window.location.hostname) && <MobileCourierTestBar list={data} />}
        {tab === 'ready' && <MobileSpxReady tab={ready} search={requestTerm} booking={booking} canBook={canBook} canMoveBack={canMoveBack} onOpenSo={onOpenSo} onOpenDo={onOpenDo} />}
        {tab === 'pickup-late' && <div style={{ ...PANEL, ...TONE.amber }}><b>{PICKUP_LATE_TITLE}</b> {PICKUP_LATE_HELP}</div>}
        {tab === 'pickup-failed' && <div style={{ ...PANEL, color: RED }}><b>SPX could not collect these parcels.</b> {PICKUP_FAILED_HELP}</div>}
        {data && !data.soNumbersComplete && (
          <div style={PANEL}>{SO_NUMBERS_INCOMPLETE} <button type="button" style={LINK} onClick={() => void list.refetch()}>Load again</button></div>
        )}
        {list.isError && (
          <div role="alert" style={{ ...PANEL, color: RED }}><b>The parcels could not be loaded.</b> {reasonOf(list.error)} <button type="button" style={LINK} onClick={() => void list.refetch()}>Try again</button></div>
        )}
        {tab !== 'ready' && list.isPending && <div style={{ fontSize: 12, color: 'var(--mut)' }}>Loading parcels...</div>}
        {data && data.salesOrders.length === 0 && <div style={{ fontSize: 12, color: 'var(--mut)' }}>{search ? 'No parcel matches this search.' : COURIER_EMPTY[tab]}</div>}
        <div style={{ opacity: list.isPlaceholderData ? 0.6 : 1 }}>
          {data?.salesOrders.map((so) => <SoCard key={so.soNumber ?? so.parcels[0]!.doId} so={so} lateAsOf={tab === 'pickup-late' ? data.loadedAt : null} onOpenSo={onOpenSo} onOpenDo={onOpenDo} booking={canBook ? booking : null} ticks={canBook ? ticks : null} onMark={canBook ? setMarking : null} />)}
        </div>
        {tab !== 'ready' && (pages > 1 || page > 1) && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', gap: 10, fontSize: 12 }}>
            <button type="button" className="btn-ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span>{page} of {pages}</span>
            <button type="button" className="btn-ghost" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </div>
      {marking && <MobileMarkPickedUp parcel={marking} onClose={() => setMarking(null)} onAnswered={() => { setMarking(null); ticks.clear(); }} />}
      {canBook && tab !== 'ready' && <MobileParcelActionBar ticks={ticks} printing={printing} />}
    </div>
  );
}

export default MobileCourierShipment;
