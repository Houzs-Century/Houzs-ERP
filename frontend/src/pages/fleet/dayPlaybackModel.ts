type LatLng = { lat: number; lng: number };

/** A fix closer than this to the last kept fix counts as parked (GPS jitter on a stopped lorry). */
export const PARKED_M = 30;

/** Milliseconds per replay step at 1x (owner 2026-12-11: 400 ms was too fast to follow). */
export const BASE_STEP_MS = 900;

export const PLAY_SPEEDS = [1, 2, 4] as const;
export type PlaySpeed = (typeof PLAY_SPEEDS)[number];

/** Metres between two points (equirectangular; exact enough for a few hundred metres). */
export function metresBetween(a: LatLng, b: LatLng): number {
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

/** The fixes the replay steps through: parked stretches collapse to one step (owner 2026-12-11), the night parked before the first move is cut (it starts at the last fix before moving), and the trailing park ends at its first fix. Returns fix indices. */
export function playSteps(fixes: readonly LatLng[]): number[] {
  if (fixes.length === 0) return [];
  const out = [0];
  for (let i = 1; i < fixes.length; i++) {
    const kept = fixes[out[out.length - 1]!]!;
    if (metresBetween(kept, fixes[i]!) >= PARKED_M) out.push(i);
  }
  const last = fixes.length - 1;
  if (out.length > 1 && out[1]! - 1 > 0) out[0] = out[1]! - 1;
  if (out[out.length - 1] !== last && out.length === 1) out.push(last);
  return out;
}
