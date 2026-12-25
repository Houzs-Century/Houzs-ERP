import { doHasArrived } from '../shared/do-shipped-states';

export type Point = { lat: number; lng: number };

/** What the SO page shows for one DO, owner rules 2026-12-15 (memory: salesperson-map-scope-decision). */
export type DoTrackState = 'delivered' | 'arrived' | 'later' | 'unassigned' | 'before' | 'live';

export type TrackDo = {
  id: string;
  soDocNo: string;
  status: string | null;
  date: string | null;
  departedAt: string | null;
  arrivedAt: string | null;
  deliveredAt: string | null;
  buildingType: string | null;
  companyId: number | null;
};

export const DEFAULT_UNLOAD_MIN = 90;

export const isDone = (d: Pick<TrackDo, 'status' | 'deliveredAt'>): boolean => doHasArrived(d.status) || !!d.deliveredAt;

/** The DO's tracking state. `lorryStartedAt` is the lorry's first "On the way" today on any of its DOs, or null. PURE. */
export function doTrackState(d: TrackDo, lorryId: string | null, today: string, lorryStartedAt: string | null): DoTrackState {
  if (isDone(d)) return 'delivered';
  if (d.arrivedAt) return 'arrived';
  if (d.date && d.date > today) return 'later';
  if (!lorryId) return 'unassigned';
  if (!lorryStartedAt) return 'before';
  return 'live';
}

/** The lorry's open DOs it serves before this one: the customer it is at now, the ones it is driving to,
 *  and the ones ahead in today's run order. Several DOs tapped On the way together (45 / 461 taps in
 *  production, 60 days to 2026-12-15) are ordered by the run, else by tap time. PURE. */
export function earlierStops(self: TrackDo, runOrder: readonly string[], lorryDos: readonly TrackDo[]): TrackDo[] {
  const runAt = (d: TrackDo) => { const i = runOrder.indexOf(d.soDocNo); return i < 0 ? Number.MAX_SAFE_INTEGER : i; };
  const t = (iso: string | null) => (iso ? Date.parse(iso) : NaN);
  const selfLeft = t(self.departedAt);
  const ahead = (d: TrackDo): boolean => {
    if (d.arrivedAt) return !self.departedAt || t(d.arrivedAt) > selfLeft;
    if (d.departedAt) {
      if (!self.departedAt) return true;
      if (runAt(d) !== Number.MAX_SAFE_INTEGER && runAt(self) !== Number.MAX_SAFE_INTEGER) return runAt(d) < runAt(self);
      return t(d.departedAt) < selfLeft;
    }
    return !self.departedAt && runAt(self) !== Number.MAX_SAFE_INTEGER && runAt(d) < runAt(self);
  };
  const rank = (d: TrackDo) => (d.arrivedAt ? 0 : d.departedAt ? 1 : 2);
  return lorryDos
    .filter((d) => d.id !== self.id && d.soDocNo !== self.soDocNo && !isDone(d) && ahead(d))
    .sort((a, b) => rank(a) - rank(b) || runAt(a) - runAt(b) || (t(a.departedAt) || 0) - (t(b.departedAt) || 0));
}

/** Unloading minutes still to come at one earlier stop: the building-type rule, less the time already on site. PURE. */
export function unloadLeftMin(ruleMin: number, arrivedAt: string | null, nowMs: number): number {
  if (!arrivedAt) return ruleMin;
  const onSite = Math.floor((nowMs - Date.parse(arrivedAt)) / 60_000);
  return Number.isFinite(onSite) ? Math.max(0, ruleMin - Math.max(0, onSite)) : ruleMin;
}

/** Minutes for a building type from the company's residence rules; unknown types take the default. PURE. */
export function unloadRuleMin(rules: ReadonlyMap<string, number>, buildingType: string | null): number {
  return rules.get((buildingType ?? '').trim().toLowerCase()) ?? DEFAULT_UNLOAD_MIN;
}

/** The earliest "On the way" among the lorry's DOs inside today's window, or null. PURE. */
export function lorryStartedAt(lorryDos: readonly TrackDo[], dayFrom: string, dayTo: string): string | null {
  const from = Date.parse(dayFrom);
  const to = Date.parse(dayTo);
  let first: string | null = null;
  for (const d of lorryDos) {
    const t = d.departedAt ? Date.parse(d.departedAt) : NaN;
    if (t >= from && t < to && (!first || t < Date.parse(first))) first = d.departedAt;
  }
  return first;
}
