type LatLng = { lat: number; lng: number };
type TimedFix = LatLng & { recorded_at: string };

/** A fix closer than this to where a stop began counts as still parked (GPS jitter on a stopped lorry). */
export const PARKED_M = 30;

const minutesBetween = (a: TimedFix, b: TimedFix) => (Date.parse(b.recorded_at) - Date.parse(a.recorded_at)) / 60_000;

/** A stop in the middle of the day is skipped only when it lasts this long (owner 2026-12-11: shorter stops stay, so delivery problems show). */
export const LONG_STOP_MIN = 120;

/** Milliseconds per replay step at 1x (owner 2026-12-11: 400 ms was too fast to follow). */
export const BASE_STEP_MS = 900;

/** A replay step lasts in proportion to the real time it covers (owner 2026-12-15: a jam and a highway must not look alike):
 *  BASE_STEP_MS for REAL_MIN_PER_STEP real minutes, never shorter than MIN_STEP_MS nor longer than MAX_STEP_MS. */
export const REAL_MIN_PER_STEP = 3;
export const MIN_STEP_MS = 350;
export const MAX_STEP_MS = 2200;

/** How long the replay stays on the way to step i at 1x, from the real minutes since the step before it. PURE. */
export function stepMs(fixes: readonly TimedFix[], steps: readonly number[], i: number): number {
  const here = fixes.at(steps.at(i) ?? fixes.length);
  const before = i > 0 ? fixes.at(steps.at(i - 1) ?? fixes.length) : undefined;
  if (here === undefined || before === undefined) return BASE_STEP_MS;
  const ms = (minutesBetween(before, here) / REAL_MIN_PER_STEP) * BASE_STEP_MS;
  return Math.min(MAX_STEP_MS, Math.max(MIN_STEP_MS, Number.isFinite(ms) ? ms : BASE_STEP_MS));
}

export const PLAY_SPEEDS = [1, 2, 4] as const;
export type PlaySpeed = (typeof PLAY_SPEEDS)[number];

/** Metres between two points (equirectangular; exact enough for a few hundred metres). */
export function metresBetween(a: LatLng, b: LatLng): number {
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}


export type PlayPlan = {
  steps: number[];
  stoppedMin: Map<number, number>;
};

/** The replay plan: the night parked before the first move is cut, a park at the end stops at its first fix, a stop of LONG_STOP_MIN or more in the day is one step labelled with its length, shorter stops play fix by fix. */
export function playPlan(fixes: readonly TimedFix[]): PlayPlan {
  const steps: number[] = [];
  const stoppedMin = new Map<number, number>();
  if (fixes.length === 0) return { steps, stoppedMin };
  const runs: Array<[number, number]> = [];
  let start = 0;
  for (let i = 1; i <= fixes.length; i++) {
    if (i === fixes.length || metresBetween(fixes[start]!, fixes[i]!) >= PARKED_M) {
      runs.push([start, i - 1]);
      start = i;
    }
  }
  runs.forEach(([a, b], k) => {
    const first = k === 0;
    const lastRun = k === runs.length - 1;
    if (a === b) { steps.push(a); return; }
    if (first && !lastRun) { steps.push(b); return; }
    if (lastRun && !first) { steps.push(a); return; }
    const mins = minutesBetween(fixes[a]!, fixes[b]!);
    if (mins >= LONG_STOP_MIN) {
      steps.push(a);
      stoppedMin.set(steps.length - 1, Math.round(mins));
      steps.push(b);
      return;
    }
    for (let i = a; i <= b; i++) steps.push(i);
  });
  return { steps, stoppedMin };
}

/** "2 h 15 min" for the replay bar. */
export function fmtStopped(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}
