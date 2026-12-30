import { useQueries, useQuery } from '@tanstack/react-query';
import { fmtDate, fmtDateTime, fmtSen } from '../../../../../shared/src/vendor/shared/format';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import { tms } from '../../../lib/tmsClient';

/** The words of `contracts/tms.openapi.json` in the TMS repository, `GET /parcels`. */
export type CourierStatus = 'BOOKED' | 'PACKED' | 'IN_TRANSIT' | 'DELIVERING' | 'DELIVERED' | 'PROBLEM' | 'CANCELLED';
export type ParcelStatusFilter = CourierStatus | 'NOT_BOOKED' | 'PICKUP_FAILED' | 'PICKUP_LATE';
export type PickupSlot = { start: string; end: string };
export type CourierError = { kind: 'DATA' | 'SYSTEM'; message: string };

export type Parcel = {
  doId: string;
  doNumber: string;
  doStatus: 'DRAFT' | 'LOADED' | 'DISPATCHED' | 'IN_TRANSIT' | 'SIGNED' | 'DELIVERED' | 'INVOICED' | 'CANCELLED';
  soNumbers: string[];
  parcelNo: number | null;
  parcelCount: number;
  customerName: string;
  state: string | null;
  postcode: string | null;
  courier: 'SPX' | null;
  trackingNo: string | null;
  status: CourierStatus | null;
  statusLabel: string | null;
  statusAt: string | null;
  needsAttention: boolean;
  canMarkPickedUp?: boolean;
  bookedAt: string | null;
  pickupSlot: PickupSlot | null;
  weightG: number | null;
  billedWeightG: number | null;
  feeEstimateSen: number | null;
  feeActualSen: number | null;
  lastError: CourierError | null;
};

export type SalesOrderParcels = { soNumber: string | null; parcels: Parcel[] };

export type ParcelList = {
  salesOrders: SalesOrderParcels[];
  page: number;
  pageSize: number;
  totalSalesOrders: number;
  soNumbersComplete: boolean;
};

/** A page of the list and when it was read, which stays with its rows while the next page loads. */
export type LoadedParcelList = ParcelList & { loadedAt: number };

export type ParcelTone = 'green' | 'amber' | 'red' | 'blue' | 'grey';

const TONES: Record<CourierStatus, ParcelTone> = {
  BOOKED: 'amber', PACKED: 'blue', IN_TRANSIT: 'blue', DELIVERING: 'blue', DELIVERED: 'green', PROBLEM: 'red', CANCELLED: 'grey',
};

export type CourierTab = 'ready' | 'created' | 'pickup-late' | 'pickup-failed' | 'all';

export const COURIER_TABS: ReadonlyArray<{ value: CourierTab; label: string; statuses: readonly ParcelStatusFilter[] }> = [
  { value: 'ready', label: 'Address confirmed', statuses: ['NOT_BOOKED'] },
  { value: 'created', label: 'SPX order created', statuses: (Object.keys(TONES) as CourierStatus[]).filter((s) => s !== 'CANCELLED') },
  { value: 'pickup-late', label: 'Pickup late', statuses: ['PICKUP_LATE'] },
  { value: 'pickup-failed', label: 'Pickup failed', statuses: ['PICKUP_FAILED'] },
  { value: 'all', label: 'All', statuses: [] },
];

export const courierTabOf = (value: string | null): CourierTab =>
  COURIER_TABS.find((t) => t.value === value)?.value ?? 'ready';

export type ParcelQuery = { tab: CourierTab; search: string; page: number };

const SEARCH_MAX = 100;

/** The path and query of one page of the list. */
export function parcelsPath({ tab, search, page }: ParcelQuery): string {
  const q = new URLSearchParams({ page: String(page) });
  const statuses = COURIER_TABS.find((t) => t.value === tab)!.statuses;
  if (statuses.length > 0) q.set('status', statuses.join(','));
  const term = search.trim().slice(0, SEARCH_MAX);
  if (term) q.set('search', term);
  return `/parcels?${q}`;
}

const fetchParcels = (query: ParcelQuery, signal: AbortSignal | null) => tms.get<ParcelList>(parcelsPath(query), { signal });

export const COURIER_PARCELS_KEY = ['courier-parcels'] as const;

const listOptions = (query: ParcelQuery) => ({
  queryKey: [...COURIER_PARCELS_KEY, query.tab, parcelsPath(query)],
  queryFn: async ({ signal }: { signal: AbortSignal }): Promise<LoadedParcelList> => ({ ...(await fetchParcels(query, signal)), loadedAt: Date.now() }),
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

const PAGED_TABS = COURIER_TABS.filter((t) => t.value !== 'ready');

/**
 * The open tab's page, with the number of SOs in every tab for the same search. "Address confirmed" has no pages and is
 * counted by `useReadyTab`. While another page or search of the
 * same tab loads, the rows before it stay. `pageGone`: the list got shorter, and the page asked for is past its end.
 */
export function useCourierParcels(open: ParcelQuery) {
  const list = useQuery<LoadedParcelList>({
    ...listOptions(open),
    enabled: open.tab !== 'ready',
    placeholderData: (before, query) => (query?.queryKey[1] === open.tab ? before : undefined),
    refetchInterval: 60_000,
  });
  const firstPages = useQueries({ queries: PAGED_TABS.map((t) => listOptions({ tab: t.value, search: open.search, page: 1 })) });
  const counts = Object.fromEntries(PAGED_TABS.map((t, i) => [t.value, firstPages[i]!.data?.totalSalesOrders ?? null])) as Record<Exclude<CourierTab, 'ready'>, number | null>;
  const pageGone = list.data !== undefined && !list.isPlaceholderData && open.page > pageCount(list.data);
  return { list, counts, pageGone };
}

/** Every parcel of a tab and search, page by page. */
export async function fetchAllParcels(tab: CourierTab, search: string, signal: AbortSignal | null): Promise<Parcel[]> {
  const parcels = new Map<string, Parcel>();
  for (let page = 1; ; page += 1) {
    const list = await fetchParcels({ tab, search, page }, signal);
    for (const p of list.salesOrders.flatMap((s) => s.parcels)) parcels.set(p.doId, p);
    if (list.salesOrders.length === 0 || page * list.pageSize >= list.totalSalesOrders) return [...parcels.values()];
  }
}

/** The pill of a parcel: the courier's words, or that there is no courier order yet. */
export function parcelPill(p: Pick<Parcel, 'status' | 'statusLabel'>): { text: string; tone: ParcelTone } {
  if (p.status === null) return { text: p.statusLabel ?? 'Not booked', tone: 'grey' };
  return { text: p.statusLabel ?? p.status, tone: TONES[p.status] };
}

const OVER_ESTIMATE = 1.2;

export type ParcelFee = { text: string; note: string | null; over: boolean };

/** Estimate and charge, and whether the courier charged over 20% more than it estimated. */
export function parcelFee(p: Pick<Parcel, 'feeEstimateSen' | 'feeActualSen'>): ParcelFee {
  const { feeEstimateSen: est, feeActualSen: charged } = p;
  const text = `${est === null ? '-' : fmtSen(est)} / ${charged === null ? '-' : fmtSen(charged)}`;
  if (charged === null) return { text, note: est === null ? null : 'Not billed yet', over: false };
  if (est === null || est === 0) return { text, note: null, over: false };
  const over = charged > est * OVER_ESTIMATE;
  return { text, note: over ? `Over 20% - check (+${Math.round((charged / est - 1) * 100)}%)` : 'Within 20%', over };
}

/** A parcel staff must look at: the TMS marked it, or its fee is far above the estimate. */
export const parcelIsRed = (p: Parcel): boolean => p.needsAttention || parcelFee(p).over;

const kg = (grams: number): string => `${(grams / 1000).toFixed(2)} kg`;

export const parcelWeight = (p: Pick<Parcel, 'weightG' | 'billedWeightG'>): { text: string; note: string | null } => ({
  text: p.weightG === null ? '-' : kg(p.weightG),
  note: p.billedWeightG !== null && p.billedWeightG !== p.weightG ? `Billed ${kg(p.billedWeightG)}` : null,
});

/** "Parcel 1 of 2", or null when the SO has one parcel or the DO is cancelled. */
export const parcelPlace = (p: Pick<Parcel, 'parcelNo' | 'parcelCount'>): string | null =>
  (p.parcelNo !== null && p.parcelCount > 1 ? `Parcel ${p.parcelNo} of ${p.parcelCount}` : null);

/** The name of a row in an SO's group. The TMS counts no cancelled DO, so a live parcel beside one is "Parcel 1 of 1". */
export const groupedParcelName = (p: Pick<Parcel, 'parcelNo' | 'parcelCount'>): string =>
  (p.parcelNo === null ? 'Cancelled parcel' : `Parcel ${p.parcelNo} of ${p.parcelCount}`);

export const shipTo = (p: Pick<Parcel, 'state' | 'postcode'>): string => [p.state, p.postcode].filter(Boolean).join(' ') || '-';

/** The other SOs with goods in this parcel. */
export const otherSos = (p: Pick<Parcel, 'soNumbers'>, soNumber: string | null): string[] => p.soNumbers.filter((n) => n !== soNumber);

/** "2026/12/29 10:00 - 19:00", with the end's date when it is another day. */
export function slotText(slot: PickupSlot | null): string {
  if (!slot) return '-';
  const end = fmtDateTime(slot.end);
  return `${fmtDateTime(slot.start)} - ${fmtDate(slot.start) === fmtDate(slot.end) ? end.split(' ')[1] : end}`;
}

const DAY_MS = 86_400_000;

/** "2 days": how long a packed parcel waits since its pickup slot ended, or since it was packed when that is later. The TMS decides which parcels are late, never below a day. */
export function lateBy(p: Pick<Parcel, 'pickupSlot' | 'statusAt'>, asOf: number): string {
  const since = [p.pickupSlot?.end, p.statusAt].flatMap((at) => (at ? [Date.parse(at)] : []));
  if (since.length === 0) return '-';
  const days = Math.max(1, Math.floor((asOf - Math.max(...since)) / DAY_MS));
  return `${days} day${days === 1 ? '' : 's'}`;
}

/** How many parcels of each status an SO has, for a closed group: "1 Delivered, 1 In Transit". */
export function statusSummary(parcels: readonly Parcel[]): string {
  const n = new Map<string, number>();
  for (const p of parcels) n.set(parcelPill(p).text, (n.get(parcelPill(p).text) ?? 0) + 1);
  return [...n].map(([text, count]) => `${count} ${text}`).join(', ');
}

export const parcelsWord = (n: number): string => `${n.toLocaleString('en-MY')} parcel${n === 1 ? '' : 's'}`;
export const pageCount = (list: Pick<ParcelList, 'totalSalesOrders' | 'pageSize'>): number => Math.max(1, Math.ceil(list.totalSalesOrders / list.pageSize));

export const PICKUP_LATE_TITLE = 'These parcels are packed, but SPX has not said that it collected them.';
export const PICKUP_LATE_HELP = 'Check whether each parcel is still in the warehouse, then ask SPX. When SPX collects a parcel, it leaves this list by itself.';
export const PICKUP_FAILED_HELP = 'When SPX tries again and picks a parcel up, it moves to In Transit by itself. After 2 failed pickups, contact the SPX account manager.';
export const SO_NUMBERS_INCOMPLETE = 'The ERP did not answer in time, so a parcel with goods of several SOs may show only one of them.';
export const COURIER_EMPTY: Record<CourierTab, string> = {
  ready: 'No SO can go by courier now. An SO is listed here after it is converted to postage in Delivery Planning, Postage Planning.',
  created: 'No parcels with an SPX order yet.', 'pickup-late': 'No late pickups.', 'pickup-failed': 'No failed pickups.', all: 'No parcels yet.',
};
