import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { tms } from '../../../lib/tmsClient';
import { COURIER_PARCELS_KEY, parcelPill, type Parcel, type ParcelList } from './courier-parcels';
import { writeFailedAs } from './mutation-error';

const TEST_SITES: ReadonlySet<string> = new Set(['houzs-erp-staging.pages.dev', 'localhost', '127.0.0.1']);

/** Where testers may move a parcel. The TMS answers 404 to everyone in production, so this only hides the bar there. */
export const isTestSite = (hostname: string): boolean => TEST_SITES.has(hostname.toLowerCase());

/** The statuses of `POST /test/parcels/status`, in the words of `contracts/tms-test.openapi.json` in the TMS repository. */
export const TEST_STEPS = [
  { value: 'PENDING_PICKUP', label: 'Pending pickup' },
  { value: 'PICKED_UP', label: 'Picked up' },
  { value: 'OUT_FOR_DELIVERY', label: 'Out for delivery' },
  { value: 'DELIVERED', label: 'Delivered' },
] as const;
export const TEST_PROBLEMS = [
  { value: 'PICKUP_FAILED', label: 'Pickup failed' },
  { value: 'ON_HOLD', label: 'On hold' },
  { value: 'DAMAGED', label: 'Damaged' },
  { value: 'LOST', label: 'Lost' },
  { value: 'RETURNING', label: 'Returning' },
  { value: 'RETURN_FAILED', label: 'Return failed' },
  { value: 'RETURNED', label: 'Returned' },
  { value: 'CANCELLED', label: 'Cancelled' },
] as const;

const STATUSES = [...TEST_STEPS, ...TEST_PROBLEMS];
type TestStatus = (typeof STATUSES)[number]['value'];
type TestMove = { doId: string; status: TestStatus };
type TestParcel = { doId: string; doNumber: string; label: string };
type SentMove = { at: number; doNumber: string; label: string };

const LOOK_AGAIN_MS = 3_000;
const LOOKS = 6;

/** One SPX parcel can stand under several SOs of the list, and is offered once. */
export function testParcels(list: ParcelList | undefined): TestParcel[] {
  const booked = new Map<string, Parcel>();
  for (const p of list?.salesOrders.flatMap((s) => s.parcels) ?? []) if (p.trackingNo !== null) booked.set(p.doId, p);
  return [...booked.values()].map((p) => ({ doId: p.doId, doNumber: p.doNumber, label: `${p.doNumber} - ${parcelPill(p).text}` }));
}

/**
 * The test bar of Courier Shipment: a tester picks a parcel and a status, and the TMS takes it as a message from SPX. The TMS
 * works on it after its answer, so the list is loaded again a few times. The picked parcel stays picked when it leaves the list,
 * so the next message never goes to another DO.
 */
export function useCourierTest(list: ParcelList | undefined) {
  const qc = useQueryClient();
  const listed = testParcels(list);
  const [picked, setPicked] = useState<TestParcel | null>(null);
  const [status, setStatus] = useState<TestStatus>('PICKED_UP');
  const [sent, setSent] = useState<SentMove | null>(null);
  const gone = picked !== null && !listed.some((p) => p.doId === picked.doId);
  const parcels = gone ? [{ ...picked, label: picked.doNumber }, ...listed] : listed;
  const parcel = parcels.find((p) => p.doId === picked?.doId) ?? parcels.at(0) ?? null;

  const move = useMutation({
    mutationFn: ({ doId, status: to }: TestMove & { doNumber: string }) => tms.post<TestMove>('/test/parcels/status', { doId, status: to }, { idempotencyKey: null }),
    onMutate: () => setSent(null),
    onSuccess: (_, m) => setSent({ at: Date.now(), doNumber: m.doNumber, label: STATUSES.find((s) => s.value === m.status)!.label }),
    onError: writeFailedAs('The test message was not sent'),
  });
  useQuery({
    queryKey: ['courier-test-look-again', sent?.at],
    enabled: sent !== null,
    queryFn: async () => {
      await Promise.all([COURIER_PARCELS_KEY, ['mfg-delivery-orders']].map((queryKey) => qc.invalidateQueries({ queryKey })));
      return true;
    },
    refetchInterval: ({ state }) => (state.dataUpdateCount < LOOKS ? LOOK_AGAIN_MS : false),
  });

  return {
    parcels, status, sent,
    doId: parcel?.doId ?? '',
    sending: move.isPending,
    pickParcel: (doId: string) => setPicked(parcels.find((p) => p.doId === doId) ?? null),
    pickStatus: (value: string) => {
      setPicked(parcel);
      setStatus(STATUSES.find((s) => s.value === value)?.value ?? 'PICKED_UP');
    },
    send: () => {
      if (!parcel) return;
      setPicked(parcel);
      move.mutate({ doId: parcel.doId, doNumber: parcel.doNumber, status });
    },
  };
}

export const NO_TEST_PARCEL = 'No parcel with an SPX order on this page.';
