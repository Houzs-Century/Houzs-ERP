import type { StopStatus } from './delivery-stop-status';
import { slotSortKey } from './fleet-day-cards';
import type { StopEta } from './live-eta';

export type AtRiskStop = { ref: string; status: StopStatus; timeRange: string | null };

/** eta: the live ETA lands after the stop's slot end. next-slot: a later slot on the same lorry has started and this stop is still open. */
export type AtRiskReason = 'eta' | 'next-slot';

export const AT_RISK_REASON_TEXT: Record<AtRiskReason, string> = {
  eta: 'Live ETA is after its slot',
  'next-slot': 'Still open and the next slot has started',
};

/** The open stops of ONE lorry's day that will likely miss their slot (Onfleet-style "at risk").
 *  Done stops and stops already Late (overdue) are left out: Late has its own pill and count.
 *  nowMinutes = Malaysia minutes after midnight when the day is today, else null (the next-slot rule is off). PURE. */
export function atRiskByRef(
  stops: readonly AtRiskStop[],
  etas: ReadonlyMap<string, StopEta>,
  nowMinutes: number | null,
): Map<string, AtRiskReason> {
  const NONE = Number.MAX_SAFE_INTEGER;
  const starts = stops.map((s) => slotSortKey(s.timeRange)).filter((m) => m !== NONE);
  const out = new Map<string, AtRiskReason>();
  for (const s of stops) {
    if (s.status === 'done' || s.status === 'overdue') continue;
    const late = etas.get(s.ref)?.lateMin;
    if (late != null && late > 0) { out.set(s.ref, 'eta'); continue; }
    const own = slotSortKey(s.timeRange);
    if (nowMinutes == null || own === NONE) continue;
    const next = Math.min(...starts.filter((m) => m > own));
    if (nowMinutes >= next) out.set(s.ref, 'next-slot');
  }
  return out;
}
