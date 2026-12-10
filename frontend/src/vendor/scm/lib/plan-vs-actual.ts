import { windowEndMinutes } from './delivery-stop-status';
import { slotSortKey } from './fleet-day-cards';
import { LIVE_ETA } from './live-eta';
import type { DayStop } from './lorry-routes-queries';

export type { DayStop };

/** One stop on the Plan vs actual card. `lateMin` > 0 = late, 0 or less = on time; read against the window's end
 *  when it has one (`lateVs` 'window'), else against the ETA at departure ('eta'); null until the crew taps Arrived. */
export type PlanVsActualRow = { ref: string; timeRange: string | null; etaAt: string | null; arrivedAt: string | null; lateMin: number | null; lateVs: 'window' | 'eta' | null };

/** Each stop's ETA as it stood when the lorry set off (the day's first "on the way" tap): Google's stored legs, the
 *  live-ETA stay per stop, waiting for a window to open, the same rule as Shorter route. No map call. PURE. */
export function planVsActual(date: string, stops: readonly DayStop[]): PlanVsActualRow[] {
  const dayStartMs = Date.parse(`${date}T00:00:00+08:00`);
  const departs = stops.map((s) => s.departedAt).filter((x): x is string => !!x).map(Date.parse).sort((a, b) => a - b);
  let clock: number | null = departs[0] ?? null;
  return stops.map((s) => {
    let etaMs: number | null = null;
    if (clock != null) {
      const opens = slotSortKey(s.timeRange);
      const arrive = clock + s.googleS * 1000;
      etaMs = opens === Number.MAX_SAFE_INTEGER ? arrive : Math.max(arrive, dayStartMs + opens * 60_000);
      clock = etaMs + LIVE_ETA.siteMin * 60_000;
    }
    const end = windowEndMinutes(s.timeRange);
    const due = end != null ? dayStartMs + end * 60_000 : etaMs;
    const arrived = s.arrivedAt ? Date.parse(s.arrivedAt) : null;
    const lateMin = arrived != null && due != null ? Math.round((arrived - due) / 60_000) : null;
    return {
      ref: s.ref, timeRange: s.timeRange, arrivedAt: s.arrivedAt,
      etaAt: etaMs == null ? null : new Date(etaMs).toISOString(),
      lateMin, lateVs: lateMin == null ? null : end != null ? 'window' : 'eta',
    };
  });
}
