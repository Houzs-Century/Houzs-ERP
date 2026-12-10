import type { MapLatLng } from '../../../vendor/scm/lib/delivery-map-model';
import type { StopEta } from '../../../vendor/scm/lib/live-eta';
import { mytClock } from '../../../vendor/scm/lib/delivery-stop-status';
import { DEFAULT_DEPART_MIN, planFrom, type PlanStop, type RunPlan } from '../../../vendor/scm/lib/route-suggest';
import type { VehiclePosition } from '../../../vendor/scm/lib/vehicle-positions';
import { platekey, type DocRowVM, type LorryRunVM } from './vm';

/** Usual order value a run may carry when the lorry has none set (Fleet: "Usual (RM 30,000)"). */
const DEFAULT_MAX_REVENUE_SEN = 3_000_000;
/** A fix older than this does not say where the lorry is now (same as the live ETA). */
const FRESH_FIX_MS = 15 * 60_000;

/** The open SO stops of a run that are late by the live ETA: the stops a Re-plan can move. PURE. */
export function atRiskDocs(run: LorryRunVM, etaByRef: ReadonlyMap<string, StopEta>): DocRowVM[] {
  return run.docs.filter((d) => d.rowType === 'so' && d.status !== 'done' && !!d.latestLiveDoId && (etaByRef.get(d.soDocNo)?.lateMin ?? 0) > 0);
}

export type LorryCapacity = { max_revenue_sen?: number | null; capacity_layer?: string | null };

/** Another own lorry the stop could ride: the best place in its remaining run and what that costs. */
export type MoveOption = {
  run: LorryRunVM;
  /** 1-based place among ALL the target trip's stops, as POST /trips/move-stop takes it. */
  position: number;
  /** The moved stop's estimated start (Malaysia minutes), and whether it is inside its slot. */
  etaMin: number | null;
  onTime: boolean;
  /** Stops of that run on time before and late after the move. */
  newlyLate: number;
  addedKm: number;
  /** Order value on the run after the move, its ceiling, and whether the ceiling applies (layer REVENUE or BOTH). */
  revenueSen: number;
  maxRevenueSen: number;
  revenueChecked: boolean;
};

type Ctx = {
  pointByRef: ReadonlyMap<string, MapLatLng>;
  homeOf: (plateKey: string) => MapLatLng | null;
  vehicles: readonly VehiclePosition[];
  capacityOf: (lorryId: string | null) => LorryCapacity | null;
  now: Date;
};

const planStop = (d: DocRowVM, p: MapLatLng): PlanStop =>
  ({ ref: d.soDocNo, lat: p.lat, lng: p.lng, timeRange: d.order.time_range ?? null, stopNo: d.stopNo, movable: true });

/** Where the moved stop does least harm in a run's remaining stops: the moved stop on time first, then fewest stops
 *  made late, then fewest km. index = place among `stops`. PURE. */
export function bestInsertion(start: MapLatLng, home: MapLatLng, stops: readonly PlanStop[], moved: PlanStop, startMin: number): { index: number; plan: RunPlan; base: RunPlan } {
  const base = planFrom(start, home, stops, startMin);
  let best: { index: number; plan: RunPlan; key: [number, number, number] } | null = null;
  for (let i = 0; i <= stops.length; i++) {
    const plan = planFrom(start, home, [...stops.slice(0, i), moved, ...stops.slice(i)], startMin);
    const newlyLate = [...plan.lateRefs].filter((r) => r !== moved.ref && !base.lateRefs.has(r)).length;
    const key: [number, number, number] = [plan.lateRefs.has(moved.ref) ? 1 : 0, newlyLate, plan.km];
    if (!best || key[0] < best.key[0] || (key[0] === best.key[0] && (key[1] < best.key[1] || (key[1] === best.key[1] && key[2] < best.key[2])))) best = { index: i, plan, key };
  }
  return { index: best!.index, plan: best!.plan, base };
}

/** The server's place for "before stop number n" (or last when n is null): every stop of the trip, of any type, counts. PURE. */
export function serverPosition(tripStopNos: readonly number[], beforeStopNo: number | null): number {
  return beforeStopNo == null ? tripStopNos.length + 1 : tripStopNos.filter((n) => n < beforeStopNo).length + 1;
}

/** Each other own lorry run of the day that is still open, with the best place for the stop, best first.
 *  A run with an open stop the map could not place is left out: its times would skip that stop. PURE. */
export function moveOptions(source: LorryRunVM, doc: DocRowVM, runs: readonly LorryRunVM[], ctx: Ctx): MoveOption[] {
  const p = ctx.pointByRef.get(doc.soDocNo);
  if (!p) return [];
  const moved = planStop(doc, p);
  const nowMin = mytClock(ctx.now).nowMinutes;
  const out: MoveOption[] = [];
  for (const r of runs) {
    const trip = r.trip;
    if (!trip || !r.isInternal || trip.id === source.trip?.id || ['COMPLETED', 'CANCELLED'].includes(trip.status.toUpperCase())) continue;
    const home = ctx.homeOf(platekey(r.plate));
    const open = r.docs.filter((d) => d.status !== 'done');
    if (!home || open.some((d) => !ctx.pointByRef.has(d.soDocNo))) continue;
    const stops = open.map((d) => planStop(d, ctx.pointByRef.get(d.soDocNo)!));
    const fix = ctx.vehicles.find((v) => v.tripId === trip.id && ctx.now.getTime() - Date.parse(v.recordedAt) < FRESH_FIX_MS);
    const depart = trip.planned_depart_at ? mytClock(new Date(trip.planned_depart_at)).nowMinutes : DEFAULT_DEPART_MIN;
    const { index, plan, base } = bestInsertion(fix ?? home, home, stops, moved, Math.max(nowMin, depart));
    const cap = ctx.capacityOf(r.lorryId);
    const layer = (cap?.capacity_layer ?? 'SETS').toUpperCase();
    out.push({
      run: r,
      position: serverPosition(trip.stops.map((s) => Number(s.stop_no) || 0), stops[index]?.stopNo ?? null),
      etaMin: plan.etaMin.get(moved.ref) ?? null,
      onTime: !plan.lateRefs.has(moved.ref),
      newlyLate: [...plan.lateRefs].filter((x) => x !== moved.ref && !base.lateRefs.has(x)).length,
      addedKm: plan.km - base.km,
      revenueSen: r.docs.reduce((a, d) => a + d.amountSen, 0) + doc.amountSen,
      maxRevenueSen: cap?.max_revenue_sen ?? DEFAULT_MAX_REVENUE_SEN,
      revenueChecked: layer === 'REVENUE' || layer === 'BOTH',
    });
  }
  const fits = (o: MoveOption) => !o.revenueChecked || o.revenueSen <= o.maxRevenueSen;
  const rank = (o: MoveOption): [number, number, number, number] => [fits(o) ? 0 : 1, o.onTime ? 0 : 1, o.newlyLate, o.addedKm];
  return out.sort((a, b) => { const x = rank(a), y = rank(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || x[3] - y[3]; });
}

/** What the source run looks like without the moved stop, for the MOVED record: open order before and after, km and
 *  late stops of both (same straight-line model as Shorter route). PURE. */
export function sourceRecord(source: LorryRunVM, doc: DocRowVM, ctx: Pick<Ctx, 'pointByRef' | 'homeOf' | 'vehicles' | 'now'>) {
  const trip = source.trip;
  const open = source.docs.filter((d) => d.status !== 'done' && d.rowType === 'so');
  const home = ctx.homeOf(platekey(source.plate));
  const before = open.map((d) => d.soDocNo);
  const after = before.filter((r) => r !== doc.soDocNo);
  const stops = open.flatMap((d) => { const p = ctx.pointByRef.get(d.soDocNo); return p ? [planStop(d, p)] : []; });
  if (!trip || !home) return { beforeOrder: before, afterOrder: after, kmBefore: 0, kmAfter: 0, lateBefore: 0, lateAfter: 0 };
  const fix = ctx.vehicles.find((v) => v.tripId === trip.id && ctx.now.getTime() - Date.parse(v.recordedAt) < FRESH_FIX_MS);
  const depart = trip.planned_depart_at ? mytClock(new Date(trip.planned_depart_at)).nowMinutes : DEFAULT_DEPART_MIN;
  const startMin = Math.max(mytClock(ctx.now).nowMinutes, depart);
  const a = planFrom(fix ?? home, home, stops, startMin);
  const b = planFrom(fix ?? home, home, stops.filter((s) => s.ref !== doc.soDocNo), startMin);
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return { beforeOrder: before, afterOrder: after, kmBefore: r1(a.km), kmAfter: r1(b.km), lateBefore: Math.min(60, a.late), lateAfter: Math.min(60, b.late) };
}
