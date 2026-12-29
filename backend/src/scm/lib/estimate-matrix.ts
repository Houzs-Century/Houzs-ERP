import { haversineKm } from './lorry-km';
import type { LatLngPoint, MatrixResult } from './maps';

const ROAD_FACTOR = 1.3;
const TOWN_KM = 30;
const TOWN_KMH = 35;
const HIGHWAY_KMH = 80;

const driveHours = (km: number) => Math.min(km, TOWN_KM) / TOWN_KMH + Math.max(0, km - TOWN_KM) / HIGHWAY_KMH;

/** Travel between points with no paid map call: straight line x 1.3, the first
 *  30 km at 35 km/h like the Last Mile estimate (frontend vendor/scm/lib/live-eta.ts), the rest at 80 km/h. */
export function estimateMatrix(points: readonly LatLngPoint[]): MatrixResult {
  const km = points.map((a) => points.map((b) => haversineKm(a, b) * ROAD_FACTOR));
  return {
    configured: true,
    ok: true,
    distanceMetres: km.map((row) => row.map((k) => Math.round(k * 1000))),
    durationSeconds: km.map((row) => row.map((k) => Math.round(driveHours(k) * 3600))),
  };
}
