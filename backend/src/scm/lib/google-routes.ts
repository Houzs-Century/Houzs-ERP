export const COMPUTE_ROUTES = 'https://routes.googleapis.com/directions/v2:computeRoutes';
export const COMPUTE_ROUTE_MATRIX = 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';

/** computeRoutes takes at most 25 intermediates; above 10 it bills Compute Routes Pro, not Essentials. */
export const MAX_INTERMEDIATES = 25;

/** No traffic (YH 2026-12-13). Essentials only with 10 or fewer intermediates and no optimizeWaypointOrder. */
export const DRIVE_NO_TRAFFIC = { travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', regionCode: 'my' } as const;

type LatLng = { lat: number; lng: number };
export const latLng = (p: LatLng) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });

/** computeRoutes body for a drive through `points` in order; `via` points are passed through, not stopped at. PURE. */
export function pathRequest(points: readonly LatLng[], via: boolean) {
  const mid = points.slice(1, -1).map((p) => (via ? { ...latLng(p), via: true } : latLng(p)));
  return {
    origin: latLng(points[0]!),
    destination: latLng(points[points.length - 1]!),
    ...(mid.length ? { intermediates: mid } : {}),
    ...DRIVE_NO_TRAFFIC,
  };
}

/** A Routes API duration ("123s") in whole seconds; missing is 0. PURE. */
export const seconds = (d: string | undefined): number => Math.round(Number.parseFloat(d ?? '0') || 0);

export type RoutesReply = { ok: true; body: unknown } | { ok: false; reason: string };

/** POST to the Routes API (key in the header; only the fields in `fieldMask` come back). Never throws. */
export async function callRoutes(url: string, apiKey: string, fieldMask: string, body: unknown): Promise<RoutesReply> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': fieldMask },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const err = (await res.json().catch((e: unknown) => ({ error: { message: `unreadable error body (${String(e)})` } }))) as {
        error?: { message?: string };
      } | null;
      const msg = err?.error?.message ? `: ${err.error.message.slice(0, 120)}` : '';
      return { ok: false, reason: `Routes API HTTP ${res.status}${msg}` };
    }
    return { ok: true, body: await res.json() };
  } catch (e) {
    return { ok: false, reason: `Routes API call failed: ${String(e instanceof Error ? e.message : e).slice(0, 120)}` };
  }
}
