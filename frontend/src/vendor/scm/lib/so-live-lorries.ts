import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';

export type MapPoint = { lat: number; lng: number };
export type DoTrackState = 'delivered' | 'arrived' | 'later' | 'unassigned' | 'before' | 'live';
export type LivePosition = { lat: number; lng: number; heading: number | null; ignition: boolean | null; recordedAt: string };
export type LiveDo = {
  headingHere: boolean;
  position: LivePosition | null;
  driven: MapPoint[];
  customer: MapPoint | null;
  earlier: Array<{ point: MapPoint | null; unloadMin: number }>;
};
export type TrackedDo = {
  doId: string; doNumber: string | null; state: DoTrackState; date: string | null; timeRange: string | null;
  departedAt: string | null; arrivedAt: string | null; deliveredAt: string | null;
  lorry: { id: string; plate: string | null; driver: string | null; startedAt: string | null } | null;
  live: LiveDo | null;
};
export type SoLiveLorries = { now: string; dos: TrackedDo[] };

/** The section refreshes every 30 s (Penpot v2); the lorry's GPS itself arrives every 5 min. */
export const SECTION_POLL_MS = 30_000;
/** Google Directions is asked at most this often per DO while the page is open; nothing is stored (owner 2026-12-15, Maps terms 3.2.3(b)). */
export const DIRECTIONS_POLL_MS = 5 * 60_000;
/** A position older than this shows a grey lorry and no arrival time (three missed 5-min GPS polls). */
export const STALE_AFTER_MIN = 15;

export function useSoLiveLorries(docNo: string) {
  return useQuery({
    queryKey: ['mfg-sales-orders', docNo, 'live-lorries'],
    queryFn: () => authedFetch<SoLiveLorries>(`/mfg-sales-orders/${encodeURIComponent(docNo)}/live-lorries`),
    refetchInterval: SECTION_POLL_MS,
    enabled: !!docNo,
  });
}

const TZ = 'Asia/Kuala_Lumpur';

/** Whole minutes from `iso` to `nowMs`, never negative. PURE. */
export function minutesSince(iso: string, nowMs: number): number {
  const ms = nowMs - Date.parse(iso);
  return Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 60_000)) : 0;
}

/** "11:40am" in Malaysia time. PURE. */
export function clockMy(iso: string | number): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('hour')}:${get('minute')}${get('dayPeriod').toLowerCase().replace(/\./g, '').replace(/\s/g, '')}`;
}

/** "Tue, 16 Dec 2026" for a YYYY-MM-DD day or an instant, in Malaysia time. PURE. */
export function dayMy(d: string): string {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T12:00:00+08:00` : d;
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
    .format(new Date(at)).replace(/^(\w+) /, '$1, ');
}

/** "About 25 min" / "About 1 h 20 min". PURE. */
export function aboutDuration(totalMin: number): string {
  const m = Math.max(1, Math.round(totalMin));
  if (m < 60) return `About ${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `About ${h} h ${r} min` : `About ${h} h`;
}

/** Arrival from Google's drive legs (seconds) plus the unloading still to come at each earlier stop. PURE. */
export function arrivalMinutes(legSeconds: readonly number[], unloadMins: readonly number[]): number {
  const drive = legSeconds.reduce((a, s) => a + s, 0) / 60;
  return drive + unloadMins.reduce((a, m) => a + m, 0);
}

export const stopsBefore = (n: number): string => `${n} stop${n === 1 ? '' : 's'} before yours`;

/** What the status line under the DO number says for a DO without a live map. PURE. */
export function closedLine(d: TrackedDo, today: string): string {
  const slot = [d.date === today ? 'Today' : d.date ? dayMy(d.date) : null, d.timeRange].filter(Boolean).join(' · ');
  const plate = d.lorry?.plate ? `Lorry ${d.lorry.plate}` : 'The lorry';
  switch (d.state) {
    case 'delivered': return `Delivered${d.deliveredAt ? ` on ${dayMy(d.deliveredAt)} at ${clockMy(d.deliveredAt)}` : ''}. Map closed.`;
    case 'arrived': return `The driver tapped Arrived${d.arrivedAt ? ` at ${clockMy(d.arrivedAt)}` : ''}. The crew is at the customer’s address. Map closed.`;
    case 'later': return `${slot ? `${slot}. ` : ''}The map opens on the delivery day, when the lorry starts driving.`;
    case 'unassigned': return `${slot ? `${slot}. ` : ''}No lorry is assigned to this DO yet. The map opens when its lorry starts driving.`;
    case 'before': return `${slot ? `${slot}. ` : ''}${plate} has not started driving today. The map opens by itself when it does.`;
    default: return '';
  }
}

/** Progress step: 0 Scheduled, 1 On the way, 2 Arrived, 3 Delivered. PURE. */
export function progressStep(d: TrackedDo): number {
  if (d.state === 'delivered') return 3;
  if (d.state === 'arrived') return 2;
  return d.state === 'live' && d.live?.headingHere ? 1 : 0;
}
