import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from '../../../components/Button';
import type { MapLatLng } from '../../../vendor/scm/lib/delivery-map-model';
import { mytClock } from '../../../vendor/scm/lib/delivery-stop-status';
import { DEFAULT_DEPART_MIN, FUEL, canReorder, drivenRun, fuelOf, straightLineKm, suggestRun, type DrivenRun, type LegKm, type PlanStop, type RouteSuggestion } from '../../../vendor/scm/lib/route-suggest';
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

/** Each run's shorter order, by plate key. `legsByPlate`: its road distances, a string = none to be had (it
 *  says why), so the straight-line estimate; no entry = still asking, so no suggestion yet. PURE. */
export function suggestionsByPlate(runs: readonly ReorderableRun[], legsByPlate: ReadonlyMap<string, LegKm | string>): Map<string, PlateSuggestion> {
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

const lateText = (now: number, after: number): string => {
  const was = now !== after ? ` (was ${now})` : after > 0 ? ' (same as now)' : '';
  return `${after === 0 ? 'No stop is late for its slot' : after === 1 ? '1 stop late for its slot' : `${after} stops late for their slots`}${was}`;
};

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
  const saved = suggestion.current.km - suggestion.suggested.km;
  const savedMin = Math.max(0, suggestion.current.driveMin - suggestion.suggested.driveMin);
  const nowFuel = fuelOf(suggestion.current.km);
  const nextFuel = fuelOf(suggestion.suggested.km);
  const savedFuelRm = Math.max(0, nowFuel.rm - nextFuel.rm);
  const apply = () => {
    const tripId = run.trip?.id;
    if (!tripId) return;
    approve.mutate(
      { tripId, stops: suggestion.changes.map((c) => ({ soDocNo: c.ref, stopNo: c.stopNo })), record: estimate },
      { onSuccess: () => { setDone(true); onApplied(); } },
    );
  };
  const stopLine = (ref: string) => {
    const d = run.docs.find((x) => x.soDocNo === ref);
    const now = suggestion.current;
    const next = suggestion.suggested;
    const wasNo = now.order.indexOf(ref) + 1;
    const newNo = next.order.indexOf(ref) + 1;
    const arrive = next.arriveMin.get(ref)!;
    const start = next.etaMin.get(ref)!;
    const reached = suggestion.driven?.atMin.get(ref);
    return (
      <li key={ref} className={`flex flex-col gap-1.5 p-3 sm:flex-row sm:items-center sm:gap-4 ${wasNo === newNo ? '' : 'bg-synced-bg/25'}`}>
        <div className="flex items-baseline gap-2 sm:w-24 sm:shrink-0 sm:flex-col sm:gap-0">
          <span className="text-[13.5px] font-bold text-ink">Stop {newNo}</span>
          <span className="text-[12px] text-ink-secondary">{wasNo === newNo ? 'same as now' : `was stop ${wasNo}`}</span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-mono text-[12.5px] font-semibold text-ink">{d && d.rowType !== 'so' ? d.codeLine || ref : ref}</div>
          {d?.customer && <div className="truncate text-[12.5px] text-ink-secondary">{d.customer}</div>}
          <div className="text-[12px] text-ink-secondary">{d?.slotLabel ? `Slot ${d.slotLabel}` : 'No slot'}</div>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2 text-[12.5px] tabular-nums text-ink-secondary sm:block sm:text-right">
          <div>{kmText(next.legKmTo.get(ref)!)} drive</div>
          <div className={`text-[13.5px] font-bold ${next.lateRefs.has(ref) ? 'text-err' : 'text-ink'}`}>Arrive {clock(arrive)}</div>
          <div className={now.lateRefs.has(ref) ? 'text-err' : undefined}>was {clock(now.arriveMin.get(ref)!)}</div>
          {start > arrive && <div>Slot opens {clock(start)}</div>}
          {reached != null && <div className={suggestion.driven!.lateRefs.has(ref) ? 'font-semibold text-err' : undefined}>Reached {clock(reached)} as stop {suggestion.driven!.order.indexOf(ref) + 1}</div>}
        </div>
      </li>
    );
  };
  const drafts = customerDrafts(run, suggestion, date);
  const messages = drafts.map((m) => (
    <div key={m.ref} className="space-y-2 rounded-md border border-border bg-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <span className="font-semibold text-ink">{m.customer}{m.phone ? ` · ${m.phone}` : ' · no phone'}</span>
        {done && (
          <button
            type="button"
            className="w-full rounded-md border border-border px-3 min-h-11 text-[12px] font-semibold text-primary hover:bg-surface-2 sm:min-h-0 sm:w-auto sm:py-1"
            onClick={() => { navigator.clipboard.writeText(m.text).then(() => setCopied((c) => new Set(c).add(m.ref)), writeFailedAs('The message was not copied')); }}
          >
            {copied.has(m.ref) ? 'Copied' : 'Copy message'}
          </button>
        )}
      </div>
      <p className={`text-[12px] text-ink-secondary ${done ? 'select-all' : ''}`}>{m.text}</p>
      {done && sendOn && <SendNewTime order={m.order} customer={m.customer} date={date} time={m.time} atMin={m.atMin} />}
    </div>
  ));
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
              <div className="mt-0.5 hidden truncate font-mono text-[11px] tabular-nums text-ink-secondary sm:block">{kmText(suggestion.suggested.km)} (was {kmText(suggestion.current.km)})</div>
            </div>
            <div className="rounded-lg border border-border bg-surface-2 p-2.5 sm:p-3">
              <div className="text-[11px] text-ink-secondary">Driving saved</div>
              <div className="mt-0.5 font-mono text-[15px] font-bold tabular-nums text-primary-ink sm:text-[18px]">{savedMin > 0 ? fmtMinutes(savedMin) : 'Same'}</div>
              <div className="mt-0.5 hidden truncate font-mono text-[11px] tabular-nums text-ink-secondary sm:block">Back at warehouse {clock(suggestion.suggested.backMin)}</div>
            </div>
            <div className="rounded-lg border border-border bg-surface-2 p-2.5 sm:p-3">
              <div className="text-[11px] text-ink-secondary">Est. fuel saved</div>
              <div className="mt-0.5 font-mono text-[15px] font-bold tabular-nums text-primary-ink sm:text-[18px]">{formatCurrency(savedFuelRm)}</div>
              <div className="mt-0.5 hidden truncate font-mono text-[11px] tabular-nums text-ink-secondary sm:block">{nextFuel.litres.toFixed(1)} L (was {nowFuel.litres.toFixed(1)} L)</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <span className="rounded-full bg-surface-dim px-2.5 py-0.5 font-semibold text-ink-secondary">{suggestion.byRoad ? 'Road distance' : `Estimate: ${suggestion.estimateWhy}`}</span>
            <span className={`rounded-full px-2.5 py-0.5 font-semibold ${suggestion.suggested.late === 0 ? 'bg-surface-dim text-ink-secondary' : 'bg-err-bg text-err'}`}>
              {lateText(suggestion.current.late, suggestion.suggested.late)}
            </span>
            {suggestion.driven && (
              <span className="rounded-full bg-surface-dim px-2.5 py-0.5 text-ink-secondary tabular-nums">
                Driven so far: {suggestion.driven.order.length} reached · {kmText(suggestion.driven.km)}
              </span>
            )}
          </div>

          <ol aria-label="Stops in the new order" className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border">
            {suggestion.suggested.order.map(stopLine)}
          </ol>

          {done && (
            <div className="space-y-2.5 rounded-lg border border-synced/40 bg-surface-2 p-3.5">
              <div className="text-[12.5px] text-ink">
                <span className="font-bold text-primary-ink">Saved.</span> {run.driverName ?? 'The driver'}&apos;s run sheet now shows the new order ({suggestion.changes.length} stops renumbered) the next time the phone refreshes.
              </div>
              <div className="font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-secondary">{sendOn ? 'Customer messages: each goes out only when you press Send' : 'Customer messages: drafted, not sent'}</div>
              {messages}
            </div>
          )}

          {!done && (
            <details className="text-[12px] text-ink-secondary">
              <summary className="cursor-pointer py-3 font-medium sm:py-1 hover:text-ink">Preview the customer messages ({drafts.length}): nothing is sent</summary>
              <div className="mt-1 space-y-2.5">
                <p>{sendOn ? 'After you approve, a customer is told only when you press Send, with the Driver Info WhatsApp and this new time.' : 'Approving sends nothing. After you approve, you can copy a message.'}</p>
                {messages}
              </div>
            </details>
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
