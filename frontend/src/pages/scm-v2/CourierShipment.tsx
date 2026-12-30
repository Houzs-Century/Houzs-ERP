import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronDown, ChevronRight, Download } from 'lucide-react';
import { fmtDateTime } from '@2990s/shared';
import { PageHeader } from '../../components/Layout';
import { TabStrip } from '../../components/TabStrip';
import { useDebouncedSearchTerm } from '../../hooks/useServerSearch';
import { useAuth } from '../../auth/AuthContext';
import { useCapability } from '../../auth/capabilities';
import { PostageNotInUse } from '../../components/PostageNotInUse';
import { canManageCourier, canOperateDeliveryOrders } from '../../auth/salesAccess';
import { cn } from '../../lib/utils';
import {
  COURIER_EMPTY, COURIER_TABS, PICKUP_FAILED_HELP, PICKUP_LATE_HELP, PICKUP_LATE_TITLE, SO_NUMBERS_INCOMPLETE, courierTabOf, fetchAllParcels, groupedParcelName, lateBy, otherSos, pageCount, parcelFee,
  parcelIsRed, parcelPill, parcelsWord, parcelWeight, shipTo, slotText, statusSummary, useCourierParcels,
  type CourierTab, type Parcel, type ParcelTone, type SalesOrderParcels,
} from '../../vendor/scm/lib/courier-parcels';
import { canFinishNow, readyRows, useBooking, useReadyTab, type Booking, type ReadyRow } from '../../vendor/scm/lib/courier-booking';
import { canTickParcel, usePrintLabels } from '../../vendor/scm/lib/courier-labels';
import { useParcelTicks, type ParcelTicks } from '../../vendor/scm/lib/courier-ticks';
import { serviceNotify } from '../../vendor/scm/lib/dialog-service';
import { MARK_PICKED_UP } from '../../vendor/scm/lib/courier-mark-picked-up';
import { LabelResultBox, MarkPickedUp, ParcelActionBar } from './ParcelActions';
import { isTestSite } from '../../vendor/scm/lib/courier-test';
import { CourierTestBar } from './CourierTestBar';
import { BookingResultBox, SpxReadyTab } from './SpxReadyTab';
import { exportCsv, secondaryBtn } from './fleet/ui';

const PILL: Record<ParcelTone, string> = {
  green: 'bg-synced/10 text-synced', amber: 'bg-warning-bg text-warning-text', red: 'bg-err/10 text-err',
  blue: 'bg-primary-soft text-primary-ink', grey: 'bg-surface-dim text-ink-secondary',
};
const TH = 'whitespace-nowrap border-b-2 border-border bg-surface-dim px-3 py-2 text-left text-[11.5px] font-semibold leading-tight text-ink';
const TD = 'whitespace-nowrap border-b border-border-subtle px-3 py-1.5 align-middle text-[13px] leading-tight text-ink';
const LINK = 'font-mono font-semibold text-primary hover:underline';

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : 'The parcels could not be loaded.');

const Box = ({ tone, children }: { tone: 'red' | 'amber'; children: ReactNode }) => (
  <div role="status" className={cn('rounded-md border px-3 py-2 text-[12.5px] leading-relaxed', tone === 'red' ? 'border-err/30 bg-err/5 text-err' : 'border-warning-text/30 bg-warning-bg text-warning-text')}>
    {children}
  </div>
);

const Note = ({ red, children }: { red: boolean; children: ReactNode }) => (
  <div className={cn('mt-0.5 text-[11.5px]', red ? 'text-err' : 'text-ink-muted')}>{children}</div>
);

const SoLink = ({ soNumber }: { soNumber: string | null }) => (
  soNumber ? <Link to={`/scm/sales-orders/${encodeURIComponent(soNumber)}`} className={LINK}>{soNumber}</Link> : <span className="text-ink-muted">No SO</span>
);

const PICKUP_FAILED_COLUMNS = ['SO No.', 'Customer', 'Postage DO', 'Tracking No.', 'Status', 'Pickup slot booked'];
const PICKUP_LATE_COLUMNS = [...PICKUP_FAILED_COLUMNS, 'Late by'];
const PARCEL_COLUMNS = ['SO No.', 'Customer', 'Postage DO', 'Tracking No.', 'Weight', 'Status', 'Fee est. / charged'];
const isPickupTab = (tab: CourierTab) => tab === 'pickup-failed' || tab === 'pickup-late';
const columnsOf = (tab: CourierTab) => (tab === 'pickup-late' ? PICKUP_LATE_COLUMNS : isPickupTab(tab) ? PICKUP_FAILED_COLUMNS : PARCEL_COLUMNS);

const TickBox = ({ name, parcels, ticks }: { name: string; parcels: readonly Parcel[]; ticks: ParcelTicks }) => (
  <input type="checkbox" aria-label={`Select ${name}`} disabled={!parcels.some(ticks.canTick)} checked={ticks.allTicked(parcels)} onChange={() => ticks.toggle(parcels)} />
);

function ParcelRow({ p, tab, asOf, soNumber, inGroup, booking, ticks, onMark }: { onMark: ((p: Parcel) => void) | null; asOf: number; ticks: ParcelTicks | null; p: Parcel; tab: CourierTab; soNumber: string | null; inGroup: boolean; booking: Booking | null }) {
  const pill = parcelPill(p);
  const fee = parcelFee(p);
  const weight = parcelWeight(p);
  const others = otherSos(p, soNumber);
  return (
    <tr data-testid="parcel-row" className={parcelIsRed(p) ? 'bg-err/5' : ticks?.allTicked([p]) ? 'bg-primary-soft' : 'bg-surface hover:bg-surface-dim'}>
      {ticks && <td className={cn(TD, 'w-9')}><TickBox name={p.doNumber} parcels={[p]} ticks={ticks} /></td>}
      <td className={cn(TD, inGroup && 'pl-9')}>
        {inGroup ? <span className="text-ink-secondary">{groupedParcelName(p)}</span> : <SoLink soNumber={soNumber} />}
        {others.length > 0 && <Note red={false}>With {others.join(', ')}</Note>}
      </td>
      <td className={TD}>
        {!inGroup && <><div className="font-medium">{p.customerName}</div><Note red={false}>{shipTo(p)}</Note></>}
      </td>
      <td className={TD}><Link to={`/scm/delivery-orders/${p.doId}`} className={LINK}>{p.doNumber}</Link></td>
      <td className={TD}>{p.trackingNo ? <span className="font-mono text-[#d23c1d]">{p.trackingNo}</span> : '-'}</td>
      {!isPickupTab(tab) && <td className={TD}>{weight.text}{weight.note && <Note red={false}>{weight.note}</Note>}</td>}
      <td className={TD}>
        <span className={cn('inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wider', PILL[pill.tone])}>{pill.text}</span>
        {p.statusAt && <Note red={false}>{fmtDateTime(p.statusAt)}</Note>}
        {p.lastError && <div className="w-[230px] whitespace-normal"><Note red>{p.lastError.message}</Note></div>}
        {booking && canFinishNow(p) && <button type="button" className="mt-1 text-[12px] font-semibold text-primary underline disabled:opacity-50" disabled={booking.busy} onClick={() => booking.tryAgainNow([p.doId])}>Try again now</button>}
      </td>
      {isPickupTab(tab)
        ? <td className={TD}>{slotText(p.pickupSlot)}</td>
        : <td className={TD}><span className={fee.over ? 'text-err' : undefined}>{fee.text}</span>{fee.note && <Note red={fee.over}>{fee.note}</Note>}</td>}
      {tab === 'pickup-late' && <td className={cn(TD, 'whitespace-nowrap font-semibold')}>{lateBy(p, asOf)}{onMark && p.canMarkPickedUp && <div><button type="button" aria-label={`${MARK_PICKED_UP} ${p.doNumber}`} className="mt-0.5 text-[11.5px] font-normal text-ink-secondary underline" onClick={() => onMark(p)}>{MARK_PICKED_UP}</button></div>}</td>}
    </tr>
  );
}

function SoRows({ so, tab, asOf, folded, onFold, booking, ticks, onMark }: { onMark: ((p: Parcel) => void) | null; asOf: number; ticks: ParcelTicks | null; so: SalesOrderParcels; tab: CourierTab; folded: boolean; onFold: () => void; booking: Booking | null }) {
  const [first] = so.parcels;
  if (so.parcels.length === 1) return <ParcelRow p={first!} tab={tab} asOf={asOf} soNumber={so.soNumber} inGroup={false} booking={booking} ticks={ticks} onMark={onMark} />;
  const Chevron = folded ? ChevronRight : ChevronDown;
  return (
    <>
      <tr data-testid="so-row" className={folded && so.parcels.some(parcelIsRed) ? 'bg-err/10' : 'bg-surface-dim'}>
        {ticks && <td className={cn(TD, 'w-9')}><TickBox name={`all parcels of ${so.soNumber ?? 'this group'}`} parcels={so.parcels} ticks={ticks} /></td>}
        <td colSpan={columnsOf(tab).length} className={TD}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <button type="button" aria-expanded={!folded} aria-label={`${folded ? 'Show' : 'Hide'} the parcels of ${so.soNumber ?? 'this group'}`} onClick={onFold} className="-ml-1 rounded p-0.5 text-primary">
              <Chevron size={16} />
            </button>
            <SoLink soNumber={so.soNumber} />
            <span className="font-semibold">{first!.customerName}</span>
            <span className="text-ink-secondary">{shipTo(first!)}</span>
            <span className="rounded-full border border-border bg-surface px-3 py-0.5 text-[12px] font-semibold text-ink-secondary">{parcelsWord(so.parcels.length)}</span>
            {folded && <span className="text-ink-secondary">{statusSummary(so.parcels)}</span>}
          </div>
        </td>
      </tr>
      {!folded && so.parcels.map((p) => <ParcelRow key={p.doId} p={p} tab={tab} asOf={asOf} soNumber={so.soNumber} inGroup booking={booking} ticks={ticks} onMark={onMark} />)}
    </>
  );
}

const EXPORT_COLUMNS = [
  { key: 'so', label: 'SO No.', getValue: (p: Parcel) => p.soNumbers.join(', ') },
  { key: 'customer', label: 'Customer', getValue: (p: Parcel) => p.customerName },
  { key: 'state', label: 'State', getValue: (p: Parcel) => p.state },
  { key: 'postcode', label: 'Postcode', getValue: (p: Parcel) => p.postcode },
  { key: 'do', label: 'Postage DO', getValue: (p: Parcel) => p.doNumber },
  { key: 'tracking', label: 'Tracking No.', getValue: (p: Parcel) => p.trackingNo },
  { key: 'weight', label: 'Weight (kg)', getValue: (p: Parcel) => (p.weightG === null ? null : p.weightG / 1000) },
  { key: 'status', label: 'Status', getValue: (p: Parcel) => parcelPill(p).text },
  { key: 'slot', label: 'Pickup slot', getValue: (p: Parcel) => slotText(p.pickupSlot) },
  { key: 'estimate', label: 'Fee estimate (RM)', getValue: (p: Parcel) => (p.feeEstimateSen === null ? null : p.feeEstimateSen / 100) },
  { key: 'charged', label: 'Fee charged (RM)', getValue: (p: Parcel) => (p.feeActualSen === null ? null : p.feeActualSen / 100) },
  { key: 'reason', label: 'Reason', getValue: (p: Parcel) => p.lastError?.message ?? null },
];

const READY_EXPORT_COLUMNS = [
  { key: 'status', label: 'Address Status', getValue: (r: ReadyRow) => r.status },
  { key: 'so', label: 'SO No.', getValue: (r: ReadyRow) => r.so },
  { key: 'customer', label: 'Customer', getValue: (r: ReadyRow) => r.customer },
  { key: 'phone', label: 'Phone', getValue: (r: ReadyRow) => r.phone },
  { key: 'state', label: 'State', getValue: (r: ReadyRow) => r.state },
  { key: 'postcode', label: 'Postcode', getValue: (r: ReadyRow) => r.postcode },
  { key: 'items', label: 'Items', getValue: (r: ReadyRow) => r.items },
  { key: 'value', label: 'Value (RM)', getValue: (r: ReadyRow) => (r.valueSen === null ? null : r.valueSen / 100) },
  { key: 'result', label: 'SPX Result', getValue: (r: ReadyRow) => r.result },
];

/** Parcels sent by courier, by SO. The list and its rules come from the TMS (`GET /api/tms/parcels`). */
export function CourierShipment() {
  return useCapability('scm.postage.on') ? <Parcels /> : <PostageNotInUse />;
}

function Parcels() {
  const [params, setParams] = useSearchParams();
  const tab = courierTabOf(params.get('tab'));
  const search = params.get('q') ?? '';
  const page = Math.max(1, Math.trunc(Number(params.get('page'))) || 1);
  const { requestTerm } = useDebouncedSearchTerm(search);
  const { list, counts, pageGone } = useCourierParcels({ tab, search: requestTerm, page });
  const { data } = list;
  const ready = useReadyTab(requestTerm);
  const { user, can, pageAccess } = useAuth();
  const canBook = canManageCourier(user);
  const onScreen = data?.salesOrders.flatMap((s) => s.parcels) ?? [];
  const allTicks = useParcelTicks(tab, onScreen, canTickParcel);
  const printing = usePrintLabels(allTicks.clear);
  const ticks = canBook ? allTicks : null;
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  const [marking, setMarking] = useState<Parcel | null>(null);

  const update = (next: Record<string, string | null>) => setParams((p) => {
    for (const [k, v] of Object.entries(next)) if (v) p.set(k, v); else p.delete(k);
    return p;
  }, { replace: true });

  const booking = useBooking(params.get('job'), (job) => update({ job }), () => { if (tab === 'ready') update({ tab: 'created', page: null }); });
  const count = (t: CourierTab) => (t === 'ready' ? ready.count : counts[t]);

  const pages = data ? pageCount(data) : null;
  useEffect(() => {
    if (pageGone) setParams((p) => { p.delete('page'); return p; }, { replace: true });
  }, [pageGone, setParams]);

  const fold = (key: string) => setFolded((was) => {
    const now = new Set(was);
    if (!now.delete(key)) now.add(key);
    return now;
  });

  const exportAll = async () => {
    if (tab === 'ready') return exportCsv('courier-shipment-ready.csv', readyRows(ready), READY_EXPORT_COLUMNS);
    setExporting(true);
    try {
      exportCsv(`courier-shipment-${tab}.csv`, await fetchAllParcels(tab, search, null), EXPORT_COLUMNS);
    } catch (e) {
      void serviceNotify({ title: 'Export failed', body: reasonOf(e), tone: 'error' });
    } finally {
      setExporting(false);
    }
  };

  const rows = tab === 'ready' ? ready.count : data?.totalSalesOrders ?? null;
  const rowsText = rows === null ? '' : `${rows.toLocaleString('en-MY')} ${tab === 'ready' ? 'row' : 'SO'}${rows === 1 ? '' : 's'}`;
  const red = onScreen.filter(parcelIsRed).length;
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Delivery" title="Courier Shipment" description="Accessories sales orders sent by courier. Tick the SOs that are ready, then create the SPX orders." />
      <TabStrip<CourierTab> value={tab} onChange={(t) => update({ tab: t, page: null })}
        options={COURIER_TABS.map((t) => ({ value: t.value, label: t.label, ...(count(t.value) === null ? {} : { count: count(t.value)! }) }))} />
      <BookingResultBox booking={booking} />
      <LabelResultBox printing={printing} />
      {canBook && tab !== 'ready' && isTestSite(window.location.hostname) && <CourierTestBar list={data} />}
      {tab === 'pickup-late' && <Box tone="amber"><b>{PICKUP_LATE_TITLE}</b> {PICKUP_LATE_HELP}</Box>}
      {tab === 'pickup-failed' && <Box tone="red"><b>SPX could not collect these parcels.</b> {PICKUP_FAILED_HELP}</Box>}
      {tab !== 'pickup-failed' && red > 0 && (
        <Box tone="red"><b>{parcelsWord(red)} on this page need{red === 1 ? 's' : ''} action.</b> A problem from SPX is shown in red, and so is a fee charged more than 20% above the estimate.</Box>
      )}
      {data && !data.soNumbersComplete && (
        <Box tone="amber">{SO_NUMBERS_INCOMPLETE} <button type="button" className="font-semibold underline" onClick={() => void list.refetch()}>Load again</button></Box>
      )}
      {list.isError && (
        <Box tone="red"><b>The parcels could not be loaded.</b> {reasonOf(list.error)} <button type="button" className="font-semibold underline" onClick={() => void list.refetch()}>Try again</button></Box>
      )}
      <div>
        <div className="mb-2.5 flex flex-wrap items-center gap-2">
          <input type="search" value={search} maxLength={100} onChange={(e) => update({ q: e.target.value, page: null })} aria-label="Search parcels"
            placeholder="Search SO / DO / tracking / customer" className="h-9 w-full rounded-md border border-border bg-surface px-3 text-[13px] text-ink outline-none focus:border-primary sm:w-72" />
          <span className="text-[12px] text-ink-muted">{rowsText}</span>
          <button type="button" disabled={exporting || !rows} onClick={() => void exportAll()} className={cn(secondaryBtn, 'ml-auto inline-flex items-center gap-1.5')}>
            <Download size={13} />{exporting ? 'Exporting...' : 'Export'}
          </button>
        </div>
        {tab === 'ready' ? <div className="space-y-3"><SpxReadyTab tab={ready} search={requestTerm} booking={booking} canBook={canBook} canMoveBack={canOperateDeliveryOrders(user, can, pageAccess)} /></div> : <div className={cn('overflow-x-auto rounded-lg border border-border bg-surface shadow-stone', list.isPlaceholderData && 'opacity-60')}>
          <table className="w-full border-separate border-spacing-0">
            <thead><tr>{ticks && <th className={TH}><TickBox name="all parcels on this page" parcels={onScreen} ticks={ticks} /></th>}{columnsOf(tab).map((c) => <th key={c} className={TH}>{c}</th>)}</tr></thead>
            <tbody>
              {data?.salesOrders.map((so) => {
                const key = so.soNumber ?? so.parcels[0]!.doId;
                return <Fragment key={key}><SoRows so={so} tab={tab} asOf={data.loadedAt} folded={folded.has(key)} onFold={() => fold(key)} booking={canBook ? booking : null} ticks={ticks} onMark={canBook ? setMarking : null} /></Fragment>;
              })}
              {(!data || data.salesOrders.length === 0) && (
                <tr><td colSpan={columnsOf(tab).length + (ticks ? 1 : 0)} className="px-3 py-10 text-center text-[13px] text-ink-muted">
                  {list.isPending ? 'Loading parcels...' : !data ? 'The parcels are not loaded.' : search ? 'No parcel matches this search.' : COURIER_EMPTY[tab]}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>}
        {marking && <MarkPickedUp parcel={marking} onClose={() => setMarking(null)} onAnswered={() => { setMarking(null); allTicks.clear(); }} />}
        {ticks && tab !== 'ready' && <ParcelActionBar ticks={ticks} printing={printing} />}
        {pages !== null && pages > 1 && (
          <div className="mt-3 flex items-center justify-end gap-3 text-[12.5px] text-ink-secondary">
            <button type="button" className={secondaryBtn} disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>Previous</button>
            <span>Page {page} of {pages}</span>
            <button type="button" className={secondaryBtn} disabled={page >= pages} onClick={() => update({ page: String(page + 1) })}>Next</button>
          </div>
        )}
      </div>
    </div>
  );
}

export default CourierShipment;
