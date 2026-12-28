import { haversineKm } from './lorry-km';
import type { LatLngPoint, MatrixResult } from './maps';

const ROAD_FACTOR = 1.3;
const AVG_KMH = 35;

/** Travel between points with no paid map call: straight line x 1.3 at 35 km/h,
 *  the same figures as the Last Mile estimate (frontend vendor/scm/lib/live-eta.ts). */
export function estimateMatrix(points: readonly LatLngPoint[]): MatrixResult {
  const km = points.map((a) => points.map((b) => haversineKm(a, b) * ROAD_FACTOR));
  return {
    configured: true,
    ok: true,
    distanceMetres: km.map((row) => row.map((k) => Math.round(k * 1000))),
    durationSeconds: km.map((row) => row.map((k) => Math.round((k / AVG_KMH) * 3600))),
  };
}
