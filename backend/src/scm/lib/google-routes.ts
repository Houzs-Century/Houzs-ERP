/** Google Routes API endpoints (developers.google.com/maps/documentation/routes). */
export const COMPUTE_ROUTES = 'https://routes.googleapis.com/directions/v2:computeRoutes';
export const COMPUTE_ROUTE_MATRIX = 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';

/** Fields every request shares: driving, no traffic (Essentials SKU, YH 2026-12-13), Malaysia. */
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

/** POST to the Routes API: key in the header, only the fields in `fieldMask` come back. */
export function postRoutes(url: string, apiKey: string, fieldMask: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': fieldMask },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
}
