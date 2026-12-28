import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from '../../../components/Button';
import type { MapLatLng } from '../../../vendor/scm/lib/delivery-map-model';
import { mytClock, windowEndMinutes } from '../../../vendor/scm/lib/delivery-stop-status';
import { DEFAULT_DEPART_MIN, FUEL, canReorder, drivenRun, fuelOf, straightLineKm, suggestRun, type DrivenRun, type LegKm, type PlanStop, type RouteSuggestion, type RunPlan } from '../../../vendor/scm/lib/route-suggest';
import { useApproveStopOrder, useRecordRouteDecision, type RouteEstimate } from '../../../vendor/scm/lib/trips-queries';
import { writeFailedAs } from '../../../vendor/scm/lib/mutation-error';
import { formatCurrency } from '../../../lib/utils';
import { todayMY } from '../../../../../shared/src/vendor/shared/format';
import { fmtKm, legPlaces, useRoadLegs } from '../../../vendor/scm/lib/lorry-routes-queries';
import { useEscapeLayer } from '../../../lib/escapeStack';
import { useTabTrap } from '../../../lib/tabTrap';
import { useRouteChangeSendOn } from '../../../vendor/scm/lib/delivery-planning-queries';
import { SendNewTime } from './SendNewTime';
import { fmtMinutes, platekey, type FleetDocRow, type LorryRun } from './board-data';

/** A suggestion plus what the lorry has really done so far (null: no stop reached yet). `byRoad`: km are road km,
 *  not the straight-line estimate; `estimateWhy`: why there is no road km, null when there is. */
export type PlateSuggestion = RouteSuggestion & { driven: DrivenRun | null; byRoad: boolean; estimateWhy: string | null };

type ReorderableRun = { plateKey: string; day: string | null; home: MapLatLng; stops: Array<PlanStop & { at: string | null }>; departMin: number };

/** The day's runs that could get a shorter order: on a trip, every stop placed on the map (its times would leave a
 *  missing one out), and two stops that may change places. A stop moves only when it is an open SO stop on this trip
 *  with its own stop number. PURE. */
export function reorderableRuns(
  runs: readonly LorryRun[],
  pointByRef: ReadonlyMap<string, MapLatLng>,
  homeOf: (plateKey: string) => MapLatLng | null,
): ReorderableRun[] {
  return runs.flatMap((r) => {
    const trip = r.trip;
    const plateKey = platekey(r.plate);
    const home = homeOf(plateKey);
    if (!trip || !home) return [];
    const stops = r.docs.flatMap((d) => {
      const p = pointByRef.get(d.soDocNo);
      const movable = d.rowType === 'so' && d.order.trip_id === trip.id && (d.status === 'scheduled' || d.status === 'overdue');
      return p ? [{ ref: d.soDocNo, lat: p.lat, lng: p.lng, timeRange: d.order.time_range ?? null, stopNo: d.stopNo, movable, at: d.arrivedAt ?? d.deliveredAt }] : [];
    });
    if (stops.length < r.docs.length || !canReorder(stops)) return [];
    return [{ plateKey, day: trip.trip_date, home, stops, departMin: trip.planned_depart_at ? mytClock(new Date(trip.planned_depart_at)).nowMinutes : DEFAULT_DEPART_MIN }];
  });
}

/** Each run's shorter order, by plate key. `legsByPlate`: its road distances, a string or null = none to be had (the
 *  string says why), so the straight-line estimate; no entry = still asking, so no suggestion yet. PURE. */
export function suggestionsByPlate(runs: readonly ReorderableRun[], legsByPlate: ReadonlyMap<string, LegKm | string | null>): Map<string, PlateSuggestion> {
  return new Map(runs.flatMap((r) => {
    const road = legsByPlate.get(r.plateKey);
    if (road === undefined) return [];
    const byRoad = typeof road === 'function';
    const legKm = byRoad ? road : straightLineKm;
    const s = suggestRun(r.home, r.stops, r.departMin, legKm);
    return s ? [[r.plateKey, { ...s, driven: drivenRun(r.home, r.stops, legKm), byRoad, estimateWhy: typeof road === 'string' ? road : null }] as const] : [];
  }));
}

/** The day's shorter routes by road, one road-distance ask per run that could change. */
export function useRouteSuggestions(
  runs: readonly LorryRun[],
  pointByRef: ReadonlyMap<string, MapLatLng>,
  homeOf: (plateKey: string) => MapLatLng | null,
): Map<string, PlateSuggestion> {
  const candidates = useMemo(() => reorderableRuns(runs, pointByRef, homeOf), [runs, pointByRef, homeOf]);
  const today = todayMY();
  const past = useMemo(() => candidates.filter((r) => r.day != null && r.day < today), [candidates, today]);
  const sets = useMemo(() => candidates.filter((r) => !past.includes(r)).map((r) => ({ key: r.plateKey, places: legPlaces([r.home, ...r.stops]) })), [candidates, past]);
  const road = useRoadLegs(sets);
  const legs = useMemo(() => new Map<string, LegKm | string>([...past.map((r) => [r.plateKey, 'this day has passed'] as const), ...road]), [past, road]);
  return useMemo(() => suggestionsByPlate(candidates, legs), [candidates, legs]);
}

/** "4.2 km less", marked when it is only the straight-line estimate. PURE. */
export const savingText = (s: { km: number; byRoad: boolean }): string => `${s.km.toFixed(1)} km less${s.byRoad ? '' : ' (estimate)'}`;

/** What a lorry card shows of a suggestion. PURE. */
export const savingOf = (s: PlateSuggestion | undefined): { km: number; byRoad: boolean } | null =>
  (s ? { km: s.current.km - s.suggested.km, byRoad: s.byRoad } : null);

const kmText = (km: number) => fmtKm(km * 1000);
const clock = (min: number) => { const h = Math.floor(min / 60) % 24; return `${h % 12 || 12}:${String(Math.round(min % 60)).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

const fuelText = (k: number) => { const f = fuelOf(k); return `${f.litres.toFixed(1)} L · ${formatCurrency(f.rm)}`; };

/** The compare rows: now (the office's order), suggested, and driven so far (the real order; '–' where the lorry has
 *  nothing to show yet, and for driving time and the trip home, which only the full run has). PURE. */
export function compareRows(now: RunPlan, next: RunPlan, driven: DrivenRun | null): Array<{ label: string; now: string; next: string; driven: string; better: boolean | null }> {
  const row = (label: string, a: number, b: number, fmt: (v: number) => string, d: string) => ({ label, now: fmt(a), next: fmt(b), driven: d, better: a === b ? null : b < a });
  return [
    row('Distance', now.km, next.km, kmText, driven ? kmText(driven.km) : '–'),
    row('Driving', now.driveMin, next.driveMin, fmtMinutes, '–'),
    row('Back at warehouse', now.backMin, next.backMin, clock, '–'),
    row('Stops after their slot', now.late, next.late, String, driven ? String(driven.lateRefs.size) : '–'),
    row('Fuel', now.km, next.km, fuelText, driven ? fuelText(driven.km) : '–'),
  ];
}

/** A message for each customer whose stop moved, for the office to send by hand. PURE. */
export function customerDrafts(run: LorryRun, suggestion: RouteSuggestion, date: string): Array<{ ref: string; customer: string; phone: string | null; time: string; atMin: number; order: FleetDocRow['order']; text: string }> {
  return suggestion.changes.flatMap((c) => {
    const d = run.docs.find((x) => x.soDocNo === c.ref);
    const at = suggestion.suggested.etaMin.get(c.ref);
    if (!d || at == null) return [];
    const name = d.customer || 'there';
    const time = `about ${clock(at)}`;
    const slot = d.slotLabel ? ` (your slot ${d.slotLabel})` : '';
    return [{
      ref: c.ref, customer: d.customer || c.ref, phone: d.phone, time, atMin: at, order: d.order,
      text: `Hi ${name}, this is Houzs delivery. Your order ${c.ref} on ${date} is now planned for ${time}${slot}. Please reply if that time does not suit you.`,
    }];
  });
}

export function RouteSuggestModal({ run, suggestion, date, onClose, onApplied }: {
  run: LorryRun; suggestion: PlateSuggestion; date: string; onClose: () => void; onApplied: () => void;
}) {
  const approve = useApproveStopOrder();
  const record = useRecordRouteDecision();
  const busy = approve.isPending || record.isPending;
  const estimate: RouteEstimate = {
    beforeOrder: suggestion.current.order, afterOrder: suggestion.suggested.order,
    kmBefore: suggestion.current.km, kmAfter: suggestion.suggested.km, lateBefore: suggestion.current.late, lateAfter: suggestion.suggested.late,
  };
  const decline = () => {
    if (!run.trip) { onClose(); return; }
    record.mutate({ tripId: run.trip.id, ...estimate }, { onSuccess: onClose });
  };
  const [done, setDone] = useState(false);
  const sendOn = useRouteChangeSendOn();
  const [copied, setCopied] = useState<Set<string>>(new Set());
  const close = () => { if (!busy) onClose(); };
  useEscapeLayer(close, true);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useTabTrap(dialogRef, true);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  const moved = new Set(suggestion.changes.map((c) => c.ref));
  const saved = suggestion.current.km - suggestion.suggested.km;
  const savedMin = Math.max(0, suggestion.current.driveMin - suggestion.suggested.driveMin);
  const nowFuel = fuelOf(suggestion.current.km);
  const nextFuel = fuelOf(suggestion.suggested.km);
  const savedFuelRm = Math.max(0, nowFuel.rm - nextFuel.rm);
  const hasDriven = suggestion.driven != null;
  const apply = () => {
    const tripId = run.trip?.id;
    if (!tripId) return;
    approve.mutate(
      { tripId, stops: suggestion.changes.map((c) => ({ soDocNo: c.ref, stopNo: c.stopNo })), record: estimate },
      { onSuccess: () => { setDone(true); onApplied(); } },
    );
  };
  const orderBadge = (ref: string) => {
    const oldPos = suggestion.current.order.indexOf(ref) + 1;
    const newPos = suggestion.suggested.order.indexOf(ref) + 1;
    if (moved.has(ref) && oldPos !== newPos) {
      return (
        <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-synced/40 bg-synced-bg px-2 py-0.5 font-mono text-[11px] font-bold text-primary-ink tabular-nums">
          #{oldPos} -&gt; #{newPos}
        </span>
      );
    }
    return (
      <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-dim px-2 py-0.5 font-mono text-[11px] text-ink-secondary tabular-nums">
        #{newPos} stays
      </span>
    );
  };
  const stopEta = (p: RunPlan, ref: string, end: number | null) => {
    const m = p.etaMin.get(ref);
    if (m == null) return '–';
    return <span className={end != null && m > end ? 'font-semibold text-err' : undefined}>{clock(m)}</span>;
  };
  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-end justify-center bg-ink/30 p-0 sm:items-center sm:p-4" onClick={() => { if (!done) close(); }}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Suggested route ${run.plate}`}
        className="flex max-h-[92vh] w-full max-w-[820px] flex-col overflow-hidden rounded-t-2xl border border-border bg-surface shadow-slab sm:max-h-[90vh] sm:rounded-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-center pt-2 pb-1 sm:hidden">
          <span className="h-1 w-10 rounded-full bg-border" />
        </div>
        <div className="flex items-start justify-between gap-3 border-b border-border px-4 pb-3 pt-2 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <div className="text-[15px] font-bold text-ink">Suggested route · {run.plate}</div>
            <div className="mt-0.5 text-[12px] text-ink-secondary">
              Swaps <span className="font-semibold text-ink">{suggestion.changes.length} {suggestion.changes.length === 1 ? 'stop' : 'stops'}</span> inside the same delivery slot. Delivered and started stops stay put.
            </div>
          </div>
          <button ref={closeRef} type="button" onClick={close} disabled={busy} aria-label="Close" className="flex h-11 w-11 shrink-0 sm:h-9 sm:w-9 items-center justify-center rounded-md text-ink-secondary hover:bg-surface-2 hover:text-ink">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            <div className="rounded-lg border border-border bg-surface-2 p-2.5 sm:p-3">
              <div className="text-[11px] text-ink-secondary">Distance saved</div>
              <div className="mt-0.5 font-mono text-[15px] font-bold tabular-nums text-primary-ink sm:text-[18px]">{kmText(saved)}</div>
              <div className="mt-0.5 hidden truncate font-mono text-[11px] tabular-nums text-ink-secondary sm:block">{kmText(suggestion.current.km)} -&gt; {kmText(suggestion.suggested.km)}</div>
            </div>
            <div className="rounded-lg border border-border bg-surface-2 p-2.5 sm:p-3">
              <div className="text-[11px] text-ink-secondary">Driving saved</div>
              <div className="mt-0.5 font-mono text-[15px] font-bold tabular-nums text-primary-ink sm:text-[18px]">{savedMin > 0 ? fmtMinutes(savedMin) : 'Same'}</div>
              <div className="mt-0.5 hidden truncate font-mono text-[11px] tabular-nums text-ink-secondary sm:block">Back {clock(suggestion.suggested.backMin)}</div>
            </div>
            <div className="rounded-lg border border-border bg-surface-2 p-2.5 sm:p-3">
              <div className="text-[11px] text-ink-secondary">Est. fuel saved</div>
              <div className="mt-0.5 font-mono text-[15px] font-bold tabular-nums text-primary-ink sm:text-[18px]">{formatCurrency(savedFuelRm)}</div>
              <div className="mt-0.5 hidden truncate font-mono text-[11px] tabular-nums text-ink-secondary sm:block">{nextFuel.litres.toFixed(1)} L (was {nowFuel.litres.toFixed(1)} L)</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <span className="rounded-full bg-surface-dim px-2.5 py-0.5 font-semibold text-ink-secondary">{suggestion.byRoad ? 'Road distance' : suggestion.estimateWhy ? `Estimate: ${suggestion.estimateWhy}` : 'Estimate'}</span>
            <span className={`rounded-full px-2.5 py-0.5 font-semibold ${suggestion.suggested.late === 0 ? 'bg-surface-dim text-ink-secondary' : 'bg-err-bg text-err'}`}>
              {suggestion.suggested.late === 0 ? '0 stops after slot' : `${suggestion.suggested.late} after slot`}
              {suggestion.current.late === suggestion.suggested.late ? ' (same as now)' : ` (was ${suggestion.current.late})`}
            </span>
            {hasDriven ? (
              <span className="rounded-full bg-surface-dim px-2.5 py-0.5 text-ink-secondary tabular-nums">
                Driven so far: {suggestion.driven!.order.length} reached · {kmText(suggestion.driven!.km)}
              </span>
            ) : (
              <span className="text-[11.5px] text-ink-secondary">Not departed yet — driven column shows after first arrival.</span>
            )}
          </div>

          <div className="hidden overflow-x-auto rounded-lg border border-border sm:block">
            <table className="w-full text-[12.5px]">
              <thead className="bg-surface-2">
                <tr className="font-mono text-[10px] uppercase tracking-brand text-ink-secondary">
                  <th className="px-3 py-2 text-left font-semibold">Order</th>
                  <th className="px-3 py-2 text-left font-semibold">Stop</th>
                  <th className="px-3 py-2 text-left font-semibold">Slot</th>
                  <th className="px-3 py-2 text-right font-semibold">Now ETA</th>
                  <th className="px-3 py-2 text-right font-semibold">Suggested ETA</th>
                  {hasDriven && <th className="px-3 py-2 text-right font-semibold">Driven</th>}
                </tr>
              </thead>
              <tbody>
                {suggestion.suggested.order.map((ref) => {
                  const d = run.docs.find((x) => x.soDocNo === ref);
                  const end = windowEndMinutes(d?.order.time_range);
                  const drivenAt = suggestion.driven?.atMin.get(ref);
                  return (
                    <tr key={ref} className={`border-t border-border-subtle ${moved.has(ref) ? 'bg-surface-2/50 font-semibold text-ink' : 'text-ink-secondary'}`}>
                      <td className="px-3 py-2.5">{orderBadge(ref)}</td>
                      <td className="max-w-[220px] truncate px-3 py-2.5">{d?.customer || ref}</td>
                      <td className="px-3 py-2.5"><span className="rounded bg-surface-dim px-1.5 py-0.5 text-[11px] font-medium text-ink-secondary">{d?.slotLabel || 'no slot'}</span></td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-ink-secondary">{stopEta(suggestion.current, ref, end)}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">{stopEta(suggestion.suggested, ref, end)}</td>
                      {hasDriven && (
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {drivenAt == null ? '–' : <span className={suggestion.driven!.lateRefs.has(ref) ? 'font-semibold text-err' : undefined}>#{suggestion.driven!.order.indexOf(ref) + 1} · {clock(drivenAt)}</span>}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="space-y-2 sm:hidden">
            {suggestion.suggested.order.map((ref) => {
              const d = run.docs.find((x) => x.soDocNo === ref);
              const end = windowEndMinutes(d?.order.time_range);
              const drivenAt = suggestion.driven?.atMin.get(ref);
              const isMoved = moved.has(ref);
              return (
                <div
                  key={ref}
                  className={`space-y-1 rounded-lg border p-3 ${isMoved ? 'border-synced/50 bg-synced-bg/25' : 'border-border bg-surface'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    {orderBadge(ref)}
                    <span className="rounded bg-surface-dim px-1.5 py-0.5 text-[11px] font-medium text-ink-secondary">{d?.slotLabel || 'no slot'}</span>
                  </div>
                  <div className={`truncate text-[13.5px] ${isMoved ? 'font-semibold text-ink' : 'text-ink-secondary'}`}>{d?.customer || ref}</div>
                  <div className="text-[12px] tabular-nums text-ink-secondary">
                    Now {stopEta(suggestion.current, ref, end)} <span className={isMoved ? 'font-semibold text-ink' : undefined}>-&gt; Suggested {stopEta(suggestion.suggested, ref, end)}</span>
                  </div>
                  {drivenAt != null && (
                    <div className={`text-[11.5px] tabular-nums ${suggestion.driven!.lateRefs.has(ref) ? 'font-semibold text-err' : 'text-ink-secondary'}`}>
                      Driven: #{suggestion.driven!.order.indexOf(ref) + 1} · {clock(drivenAt)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {done && (
            <div className="space-y-2.5 rounded-lg border border-synced/40 bg-surface-2 p-3.5">
              <div className="text-[12.5px] text-ink">
                <span className="font-bold text-primary-ink">Saved.</span> {run.driverName ?? 'The driver'}&apos;s run sheet now shows the new order ({suggestion.changes.length} stops renumbered) the next time the phone refreshes.
              </div>
              <div className="font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-secondary">{sendOn ? 'Customer messages: each goes out only when you press Send' : 'Customer messages: drafted, not sent'}</div>
              {customerDrafts(run, suggestion, date).map((m) => (
                <div key={m.ref} className="space-y-2 rounded-md border border-border bg-surface p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                    <span className="font-semibold text-ink">{m.customer}{m.phone ? ` · ${m.phone}` : ' · no phone'}</span>
                    <button
                      type="button"
                      className="w-full rounded-md border border-border px-3 min-h-11 text-[12px] font-semibold text-primary hover:bg-surface-2 sm:min-h-0 sm:w-auto sm:py-1"
                      onClick={() => { navigator.clipboard.writeText(m.text).then(() => setCopied((c) => new Set(c).add(m.ref)), writeFailedAs('The message was not copied')); }}
                    >
                      {copied.has(m.ref) ? 'Copied' : 'Copy message'}
                    </button>
                  </div>
                  <p className="select-all text-[12px] text-ink-secondary">{m.text}</p>
                  {sendOn && <SendNewTime order={m.order} customer={m.customer} date={date} time={m.time} atMin={m.atMin} />}
                </div>
              ))}
            </div>
          )}

          <details className="text-[11.5px] text-ink-secondary">
            <summary className="cursor-pointer py-3 font-medium sm:py-1 hover:text-ink">How this is worked out</summary>
            <p className="mt-1 pl-4">{suggestion.byRoad ? 'Road km from Google Maps' : 'No road distance for this run, so km is an estimate: straight line x 1.3'}, at 35 km/h, 30 min a stop; fuel {FUEL.litresPerKm} L/km at {formatCurrency(FUEL.rmPerLitre)}/L. Driven: the real order and arrival times; km is worked out the same way over that order.</p>
          </details>
        </div>

        <div className="border-t border-border bg-surface-2 p-3.5 sm:px-5 sm:py-3">
          {done ? (
            <div className="flex justify-end">
              <Button variant="primary" className="max-sm:h-11 w-full justify-center sm:w-auto" onClick={onClose}>Done: run order saved</Button>
            </div>
          ) : (
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
              <Button variant="secondary" className="max-sm:h-11 w-full justify-center sm:w-auto" onClick={decline} disabled={busy}>Decline</Button>
              <Button variant="primary" className="max-sm:h-11 w-full justify-center sm:w-auto" onClick={apply} disabled={busy || !run.trip}>{approve.isPending ? 'Saving…' : 'Approve new order'}</Button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
