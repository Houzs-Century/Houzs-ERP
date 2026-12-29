import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import { tms } from '../../../lib/tmsClient';
import { authedFetch } from './authed-fetch';
import { COURIER_PARCELS_KEY, fetchAllParcels, type CourierError, type Parcel, type PickupSlot } from './courier-parcels';
import { writeFailedAs } from './mutation-error';
import { serviceConfirm } from './dialog-service';
import { useFeeEstimates } from './spx-fees';
import { addressQuestion, editPlans, findReady, itemsText, measured, newParcels, plansFor, slotKey, slotsOn, splitBySo, valueOf, withAddressOf, withoutAddresses, type Measures, type NewParcel, type ParcelDetails, type PlanEdit, type ReadySo, type SoPlan } from './spx-parcels';

export type BookingResult = {
  doId: string;
  doNumber: string | null;
  result: 'BOOKED' | 'FAILED' | 'NOT_CONFIRMED' | 'ERP_PENDING' | 'CANCELLED';
  trackingNo: string | null;
  feeEstimateSen: number | null;
  error: CourierError | null;
  note: string | null;
};
export type BookingJob = { jobId: string; finishedAt: string | null; parcels: BookingResult[] };
export type Courier = { code: string; name: string; pickupSlots: PickupSlot[]; problem: string | null };
export type BookingRequest = { courier: 'SPX' | null; pickupSlot: PickupSlot | null; parcels: Array<{ doId: string; details: ParcelDetails | null }> };
type CreatedDrafts = { parcels: Array<{ index: number; doId: string; doNumber: string; detailsSaved: boolean }> };

export const READY_KEY = ['mfg-delivery-orders', 'postage-ready'] as const;
const jobKey = (jobId: string | null) => ['courier-booking', jobId] as const;
const ASK_AGAIN_MS = 3_000;
const TOO_LONG_MS = 10 * 60_000;

/**
 * "Address confirmed": the SOs the ERP says can go by courier, and the draft postage DOs without an SPX order. An SO with
 * a problem to correct first cannot be ticked. `all` is every SO that can be ticked, whatever the search is.
 */
export function useReadyTab(search: string) {
  const ready = useQuery({
    queryKey: READY_KEY,
    queryFn: () => authedFetch<{ salesOrders: ReadySo[] }>('/delivery-orders-mfg/postage-ready').then((r) => r.salesOrders),
    staleTime: 30_000,
    retry: retryUnlessClientError,
  });
  const drafts = useQuery({
    queryKey: [...COURIER_PARCELS_KEY, 'ready', search.trim()],
    queryFn: ({ signal }) => fetchAllParcels('ready', search, signal),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: retryUnlessClientError,
  });
  const sos = findReady(ready.data ?? [], search);
  return {
    sos,
    drafts: drafts.data ?? [],
    all: (ready.data ?? []).filter((s) => s.problem === null),
    count: ready.data && drafts.data ? sos.length + drafts.data.length : null,
    loading: ready.isPending || drafts.isPending,
    failures: [
      ...(ready.isError ? [{ what: 'The SOs could not be loaded.', reason: ready.error.message, again: () => void ready.refetch() }] : []),
      ...(drafts.isError ? [{ what: 'The draft postage DOs could not be loaded.', reason: drafts.error.message, again: () => void drafts.refetch() }] : []),
    ],
  };
}

const useSpxSlots = (enabled: boolean) => useQuery({
  enabled,
  queryKey: ['couriers'],
  queryFn: ({ signal }) => tms.get<{ couriers: Courier[] }>('/couriers', { signal }).then((r) => r.couriers.find((c) => c.code === 'SPX') ?? null),
  staleTime: 60_000,
  retry: retryUnlessClientError,
});

/**
 * The pickup slot of the form: the earliest one until staff pick another. SPX is asked when the slot is `needed`, and there
 * is no slot while it is asked. `pickedIsGone`: SPX no longer offers the picked slot, so the earliest one took its place.
 */
export function useSlotChoice(needed: boolean) {
  const spx = useSpxSlots(needed);
  const [picked, setPicked] = useState<string | null>(null);
  const loading = spx.isPending || spx.isFetching;
  const slots = loading || spx.isError ? [] : spx.data?.pickupSlots ?? [];
  const pickedNow = slots.find((s) => slotKey(s) === picked);
  const slot = pickedNow ?? slots.at(0) ?? null;
  const why = (): string | null => {
    if (loading || slot !== null) return null;
    if (spx.isError) return spx.error.message;
    return !spx.data ? 'SPX is not switched on for this company.' : spx.data.problem ?? 'SPX offers no pickup slot now.';
  };
  return {
    slots, slot, loading, problem: why(),
    pickedIsGone: picked !== null && slot !== null && pickedNow === undefined,
    reload: () => void spx.refetch(),
    pick: (key: string) => setPicked(key),
    pickDay: (day: string) => setPicked(slotsOn(slots, day).map(slotKey).at(0) ?? null),
  };
}
export type SlotChoice = ReturnType<typeof useSlotChoice>;

export function useRefreshLists() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: COURIER_PARCELS_KEY });
    void qc.invalidateQueries({ queryKey: ['mfg-delivery-orders'] });
  };
}

export function useStillOpen() {
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  return () => open.current;
}

export const mayHaveGoneThrough = (e: unknown): boolean => (e as { transient?: unknown } | null)?.transient === true;
const erpRefusedTheDrafts = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 'parcels_refused';

/**
 * Orders the pickup of draft postage DOs and follows the booking. The page holds `jobId`, so the results outlive the form.
 * `tooLong`: no end after 10 minutes. The TMS goes on by itself, and booking again is safe.
 * `onAllBooked` runs once, when a booking started on this screen ends with an SPX order for every parcel.
 */
export function useBooking(jobId: string | null, setJobId: (jobId: string | null) => void, onAllBooked: () => void) {
  const qc = useQueryClient();
  const refreshLists = useRefreshLists();
  const stillOpen = useStillOpen();
  const started = useRef<string | null>(null);
  const [since, setSince] = useState({ jobId, at: Date.now() });
  if (since.jobId !== jobId) setSince({ jobId, at: Date.now() });

  const job = useQuery({
    queryKey: jobKey(jobId),
    queryFn: ({ signal }) => tms.get<BookingJob>(`/parcels/bookings/${encodeURIComponent(jobId!)}`, { signal }),
    enabled: jobId !== null,
    refetchInterval: ({ state }) => (state.data?.finishedAt || (state.status === 'error' && state.data === undefined) ? false : ASK_AGAIN_MS),
    retry: retryUnlessClientError,
  });
  const book = useMutation({
    mutationFn: (request: BookingRequest) => tms.post<BookingJob>('/parcels/book', request, { idempotencyKey: null }),
    onSuccess: (now) => {
      qc.setQueryData(jobKey(now.jobId), now);
      if (!stillOpen()) return;
      started.current = now.jobId;
      setJobId(now.jobId);
    },
    onError: (e) => writeFailedAs(`${mayHaveGoneThrough(e) ? 'We do not know yet whether the SPX booking started' : 'The SPX booking was not started'}. The draft postage DOs are kept`)(e),
    onSettled: refreshLists,
  });

  const done = job.data?.parcels.length ?? 0;
  const finished = job.data?.finishedAt ?? null;
  useEffect(() => {
    if (done > 0 || finished !== null) refreshLists();
    if (finished === null || started.current !== jobId) return;
    started.current = null;
    if (job.data?.parcels.every((p) => p.result === 'BOOKED')) onAllBooked();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the lists change only when a parcel is done
  }, [done, finished]);

  const lost = job.isError && job.data === undefined;
  const running = book.isPending || (jobId !== null && finished === null && !lost);
  const tooLong = running && jobId !== null && Math.max(job.dataUpdatedAt, job.errorUpdatedAt) - since.at > TOO_LONG_MS;
  return {
    job: job.data ?? null,
    error: lost ? job.error : null,
    running,
    busy: running && !tooLong,
    tooLong,
    book: book.mutate,
    tryAgainNow: (doIds: readonly string[]) => book.mutate({ courier: null, pickupSlot: null, parcels: doIds.map((doId) => ({ doId, details: null })) }),
    clear: () => setJobId(null),
  };
}
export type Booking = ReturnType<typeof useBooking>;

/**
 * Makes the draft postage DOs, then books them. The key stays while nobody knows whether the drafts were made, and `unsure`
 * keeps the form as it was, so the same press never makes a second set. After that only the ERP's own refusal proves that nothing was made. A refusal
 * that made nothing gets a new key.
 */
export function useCreateDrafts(book: Booking['book'], onCreated: () => void) {
  const refreshLists = useRefreshLists();
  const stillOpen = useStillOpen();
  const [key, setKey] = useState(newIdempotencyKey);
  const [unsure, setUnsure] = useState(false);
  const create = useMutation({
    mutationFn: async ({ plans, slot }: { plans: readonly SoPlan[]; slot: PickupSlot }) => {
      const parcels: NewParcel[] = newParcels(plans);
      const made = await tms.post<CreatedDrafts>('/parcels', { courier: 'SPX', parcels }, { idempotencyKey: key });
      return { courier: 'SPX' as const, pickupSlot: slot, parcels: made.parcels.map((p) => ({ doId: p.doId, details: p.detailsSaved ? null : parcels[p.index]!.details })) };
    },
    onSuccess: (request) => {
      book(request);
      onCreated();
    },
    onError: (e) => {
      const unknown = mayHaveGoneThrough(e) || (unsure && !erpRefusedTheDrafts(e));
      setUnsure(unknown);
      if (!unknown) setKey(newIdempotencyKey());
      refreshLists();
      if (!stillOpen()) writeFailedAs(unknown ? 'We do not know yet whether the postage DOs were made' : 'The SPX orders were not created')(e);
    },
  });
  return { create: create.mutate, creating: create.isPending, error: create.error, unsure, forget: create.reset };
}

/**
 * The Create SPX Orders form of both screens. `question`: the SOs of one parcel have different addresses, and staff say
 * whether it is one place. A picked address is sent at once, unless the picked slot is gone, and picks for other parcels stay. Back clears them all.
 */
export function useCreateForm(sos: readonly ReadySo[], book: Booking['book'], onClose: () => void, onCreated: () => void) {
  const [plans, setPlans] = useState(() => plansFor(sos));
  const [step, setStep] = useState<1 | 2>(1);
  const choice = useSlotChoice(step === 2);
  const fee = useFeeEstimates(plans, step === 2);
  const { create, creating, error, unsure, forget } = useCreateDrafts(book, onCreated);
  const { slot } = choice;
  const question = addressQuestion(error, plans);
  const send = (now: readonly SoPlan[]) => { if (slot) create({ plans: now, slot }); else forget(); };
  const toStep1 = (now: SoPlan[]) => {
    setPlans(now);
    setStep(1);
  };
  return {
    plans, step, choice, fee, creating, error, unsure, question,
    edit: (e: PlanEdit) => setPlans((was) => editPlans(was, e)),
    next: () => setStep(2),
    back: () => toStep1(withoutAddresses(plans)),
    submit: () => send(plans),
    pickAddressOf: (soNumber: string) => {
      const now = withAddressOf(plans, question!.key, soNumber);
      setPlans(now);
      if (choice.pickedIsGone) forget();
      else send(now);
    },
    notOnePlace: () => {
      forget();
      toStep1(splitBySo(plans, question!.key));
    },
    close: async () => {
      if (creating) return;
      const typed = plans.some((p) => p.parcels.some(({ kg }) => kg !== ''));
      if (typed && !await serviceConfirm({ title: 'Close without creating?', body: 'The weights you keyed in will be lost.', confirmLabel: 'Close' })) return;
      onClose();
    },
  };
}

type DoForPost = { deliveryOrder: { warehouse_id: string | null }; items: Array<{ line_total_sen: number | null }> };

/** Books drafts again. A draft whose weight was never saved needs it now, with the warehouse and value its DO has. */
export function useRetryDrafts(book: Booking['book'], onSent: () => void) {
  const stillOpen = useStillOpen();
  const send = useMutation({
    mutationFn: async ({ parcels, measures, slot }: { parcels: readonly Parcel[]; measures: ReadonlyMap<string, Measures>; slot: PickupSlot }): Promise<BookingRequest> => ({
      courier: 'SPX',
      pickupSlot: slot,
      parcels: await Promise.all(parcels.map(async (p) => {
        const typed = measures.get(p.doId);
        if (typed === undefined) return { doId: p.doId, details: null };
        const m = measured(typed);
        if ('problem' in m) throw new Error(`${p.doNumber}: ${m.problem}`);
        const { deliveryOrder, items } = await authedFetch<DoForPost>(`/delivery-orders-mfg/${p.doId}`);
        if (!deliveryOrder.warehouse_id) throw new Error(`${p.doNumber} has no warehouse.`);
        const declaredValueSen = Math.max(0, items.reduce((sum, i) => sum + Number(i.line_total_sen ?? 0), 0));
        return { doId: p.doId, details: { returnWarehouseId: deliveryOrder.warehouse_id, ...m, declaredValueSen } };
      })),
    }),
    onSuccess: (request) => {
      book(request);
      onSent();
    },
    onError: (e) => { if (!stillOpen()) writeFailedAs('The SPX orders were not booked again')(e); },
  });
  return { send: send.mutate, sending: send.isPending, error: send.error };
}

/** SPX has the order but the DO is still a draft: only the end is missing, and no pickup slot is needed. */
export const canFinishNow = (p: Pick<Parcel, 'doStatus' | 'status' | 'lastError'>): boolean =>
  p.doStatus === 'DRAFT' && p.status !== null && p.status !== 'CANCELLED' && p.lastError !== null;

/** The results of a booking in words, for the box above the list. */
export function bookingWords(job: BookingJob | null) {
  const parcels = job?.parcels ?? [];
  const booked = parcels.filter((p) => p.result === 'BOOKED');
  const other = parcels.filter((p) => p.result !== 'BOOKED');
  const line = (p: BookingResult) => ({ doId: p.doId, name: p.doNumber ?? 'A postage DO', text: p.error?.message ?? p.note ?? (p.result === 'CANCELLED' ? 'Cancelled. Make a new parcel.' : 'Not booked.') });
  return {
    booked: booked.length,
    failed: other.length,
    problems: other.map(line),
    notes: booked.filter((p) => p.note !== null).map(line),
    unfinished: other.filter((p) => p.result === 'NOT_CONFIRMED' || p.result === 'ERP_PENDING').map((p) => p.doId),
  };
}
export const ordersWord = (n: number): string => `${n.toLocaleString('en-MY')} SPX order${n === 1 ? '' : 's'}`;
export type ReadyTab = ReturnType<typeof useReadyTab>;

/** The rows of "Address confirmed" as one table, for the export. */
export const readyRows = ({ sos, drafts }: Pick<ReadyTab, 'sos' | 'drafts'>) => [
  ...drafts.map((p) => ({
    status: 'Draft postage DO', so: p.soNumbers.join(', '), customer: p.customerName, phone: null, state: p.state, postcode: p.postcode, items: p.doNumber, valueSen: null, result: draftResult(p, false),
  })),
  ...sos.map((s) => ({
    status: NOT_CONFIRMED_BY_CUSTOMER, so: s.soNumber, customer: s.customerName, phone: s.phone, state: s.state, postcode: s.postcode, items: itemsText(s.lines), valueSen: valueOf(s.lines), result: s.problem,
  })),
];
export type ReadyRow = ReturnType<typeof readyRows>[number];

/** No customer has confirmed an address yet: the link that asks them is not built. */
export const NOT_CONFIRMED_BY_CUSTOMER = 'Not confirmed by customer';
export const BOOKING_TOO_LONG = 'This takes too long. The system goes on by itself. You can press Retry on the parcels, a DO never gets two SPX orders.';
export const draftResult = (p: Pick<Parcel, 'lastError'>, busy: boolean): string => p.lastError?.message ?? (busy ? 'Booking...' : 'Not booked yet.');

/** Where to correct a parcel SPX refused for its details. The SO's address is locked once it has a DO, so it is the DO. Null when there is nothing to correct. */
export const correctOnDo = (p: Pick<Parcel, 'status' | 'lastError'>): string | null =>
  p.status === null && p.lastError?.kind === 'DATA' ? 'If the address or phone is wrong, correct it on the DO, then press Retry.' : null;
