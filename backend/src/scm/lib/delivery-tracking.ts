import { mytDateOf } from './my-time';

/** Page opens per link that still load the Google map; past it the page shows text only (owner 2026-12-11, option 1). */
export const TRACK_MAX_MAP_OPENS = 30;

/** A lorry fix older than this is not shown to a customer. Trackers report every 5 min, phones every ~25 s. */
export const TRACK_FIX_FRESH_MS = 15 * 60_000;

/** Straight-line ETA: road factor over a city average speed, the Last Mile board's live-ETA constants. */
export const TRACK_ETA = { roadFactor: 1.3, avgKmh: 35 } as const;

/**
 * What the customer is told. `null` = the link shows nothing (draft or cancelled order).
 * The map opens only in `on_the_way`: the driver taps "On the way" per delivery order
 * (production 2026-11: 80 of 82 multi-drop lorry-days started each order apart), so an
 * IN_TRANSIT order started today means the lorry is heading to THIS customer, never to
 * an earlier customer's address.
 */
export type TrackPhase = 'scheduled' | 'on_the_way' | 'arrived' | 'delivered';

export type TrackDo = { status: string; departureAt: string | null; arrivalAt: string | null };

const DONE = new Set(['SIGNED', 'DELIVERED', 'INVOICED']);
const HIDDEN = new Set(['DRAFT', 'CANCELLED']);

export function trackPhase(d: TrackDo, today: string): TrackPhase | null {
  const status = d.status.toUpperCase();
  if (HIDDEN.has(status)) return null;
  if (DONE.has(status)) return 'delivered';
  if (status !== 'IN_TRANSIT' || !d.departureAt || mytDateOf(d.departureAt) !== today) return 'scheduled';
  if (d.arrivalAt && Date.parse(d.arrivalAt) >= Date.parse(d.departureAt)) return 'arrived';
  return 'on_the_way';
}

export type TrackFix = { lat: number; lng: number; recordedAt: string; heading: number | null };

/** The lorry's position for a customer: a fresh tracker fix first, else a fresh phone fix, else none (never a stale one). */
export function pickTrackFix(tracker: TrackFix | null, phone: TrackFix | null, now: number): TrackFix | null {
  const fresh = (f: TrackFix | null) => f != null && Number.isFinite(f.lat) && Number.isFinite(f.lng) && now - Date.parse(f.recordedAt) <= TRACK_FIX_FRESH_MS;
  if (fresh(tracker)) return tracker;
  if (fresh(phone)) return phone;
  return null;
}

export function mapAllowed(openCount: number): boolean {
  return openCount <= TRACK_MAX_MAP_OPENS;
}

function straightKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Minutes to the door, rounded up to 5 (a guess, so never false precision); at least 5. */
export function trackEtaMinutes(from: { lat: number; lng: number }, to: { lat: number; lng: number }): number {
  const min = ((straightKm(from, to) * TRACK_ETA.roadFactor) / TRACK_ETA.avgKmh) * 60;
  return Math.max(5, Math.ceil(min / 5) * 5);
}
