import { useQuery } from '@tanstack/react-query';
import { fmtDate, fmtDayMonth, fmtDayMonthRange, fmtTime } from '../../../../../shared/src/vendor/shared/format';
import { authedFetch } from './authed-fetch';
import type { CourierStatus } from './courier-parcels';
import { SECTION_POLL_MS } from './so-live-lorries';

/** One SPX parcel of an SO, from `GET /mfg-sales-orders/:docNo/parcels`. `fromCourier` false: no steps from SPX, the status is the DO's. */
export type SoParcel = {
  doId: string; doNumber: string; courier: 'SPX' | null; trackingNo: string | null;
  status: CourierStatus; statusLabel: string; statusAt: string | null; bookedAt: string | null;
  expectedDelivery: { from: string; to: string } | null;
  steps: Array<{ status: CourierStatus; statusLabel: string; at: string }>;
  fromCourier: boolean;
  items: Array<{ name: string; qty: number; otherSo: string | null }>;
};

export function useSoParcels(docNo: string) {
  return useQuery({
    queryKey: ['mfg-sales-orders', docNo, 'parcels'],
    queryFn: () => authedFetch<{ parcels: SoParcel[] }>(`/mfg-sales-orders/${encodeURIComponent(docNo)}/parcels`).then((r) => r.parcels),
    refetchInterval: SECTION_POLL_MS,
    enabled: !!docNo,
  });
}

/** SPX's own site. It has no confirmed address for one parcel, so staff paste the number there. */
export const SPX_SITE = 'https://spx.com.my/';

export const PARCEL_STEPS = ['Booked', 'In transit', 'Delivering', 'Delivered'];
const STEP_OF: Record<CourierStatus, number | null> = { BOOKED: 0, PACKED: 0, IN_TRANSIT: 1, DELIVERING: 2, DELIVERED: 3, PROBLEM: null, CANCELLED: null };

/** How far the parcel came. A problem stays at the last good step; a cancelled order has no progress. PURE. */
export function parcelStep(p: Pick<SoParcel, 'status' | 'steps'>): number | null {
  if (p.status === 'CANCELLED') return null;
  return STEP_OF[p.status] ?? p.steps.map((s) => STEP_OF[s.status]).filter((n): n is number => n !== null).at(-1) ?? 0;
}

const when = (iso: string): string => `${fmtDayMonth(iso)} ${fmtTime(iso)}`;
export const stepTime = when;

/** The days SPX expects to deliver, while the parcel is still coming. PURE. */
export function expectedDays(p: Pick<SoParcel, 'status' | 'expectedDelivery'>): string | null {
  if (!p.expectedDelivery || p.status === 'DELIVERED' || p.status === 'PROBLEM' || p.status === 'CANCELLED') return null;
  return fmtDayMonthRange(p.expectedDelivery.from, p.expectedDelivery.to);
}

/** The short line under the DO number. PURE. */
export function parcelRowLine(p: Pick<SoParcel, 'statusAt' | 'bookedAt' | 'status'>): string {
  if (p.status === 'BOOKED' && p.bookedAt) return `SPX parcel · booked ${when(p.bookedAt)}`;
  return p.statusAt ? `SPX parcel · ${when(p.statusAt)}` : 'SPX parcel';
}

/** What is happening with the parcel, in a sentence. PURE. */
export function parcelLine(p: Pick<SoParcel, 'status' | 'statusLabel' | 'statusAt'>): string {
  switch (p.status) {
    case 'BOOKED': case 'PACKED': return 'SPX has not collected this parcel yet.';
    case 'IN_TRANSIT': return 'SPX has the parcel and it is on its way.';
    case 'DELIVERING': return 'The SPX rider has the parcel and is delivering it.';
    case 'DELIVERED': return p.statusAt ? `Delivered on ${fmtDate(p.statusAt)} at ${fmtTime(p.statusAt)}.` : 'Delivered.';
    case 'PROBLEM': return `SPX reported a problem: ${p.statusLabel}.`;
    case 'CANCELLED': return 'The SPX order of this parcel is cancelled.';
  }
}
