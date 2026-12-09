import { useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from '../../../components/Button';
import type { MapLatLng } from '../../../vendor/scm/lib/delivery-map-model';
import { mytClock, windowEndMinutes } from '../../../vendor/scm/lib/delivery-stop-status';
import { DEFAULT_DEPART_MIN, FUEL, fuelOf, suggestRun, type PlanStop, type RouteSuggestion, type RunPlan } from '../../../vendor/scm/lib/route-suggest';
import { useApproveStopOrder } from '../../../vendor/scm/lib/trips-queries';
import { formatCurrency } from '../../../lib/utils';
import { fmtKm } from '../../../vendor/scm/lib/lorry-routes-queries';
import { useEscapeLayer } from '../../../lib/escapeStack';
import { fmtMinutes, platekey, type LorryRunVM } from './vm';

/** Each lorry run with a trip that has a shorter order, by plate key. Uses only the map's points (no extra read).
 *  A stop moves only when it is an open SO stop on this trip with its own stop number. A run with a stop the map
 *  could not place gets no suggestion: its times would leave that stop out. PURE. */
export function suggestionsByPlate(
  runs: readonly LorryRunVM[],
  pointByRef: ReadonlyMap<string, MapLatLng>,
  homeOf: (plateKey: string) => MapLatLng | null,
): Map<string, RouteSuggestion> {
  const out = new Map<string, RouteSuggestion>();
  for (const r of runs) {
    const trip = r.trip;
    const home = homeOf(platekey(r.plate));
    if (!trip || !home || r.docs.some((d) => !pointByRef.has(d.soDocNo))) continue;
    const stops: PlanStop[] = r.docs.flatMap((d) => {
      const p = pointByRef.get(d.soDocNo);
      if (!p) return [];
      const movable = d.rowType === 'so' && d.order.trip_id === trip.id && (d.status === 'scheduled' || d.status === 'overdue');
      return [{ ref: d.soDocNo, lat: p.lat, lng: p.lng, timeRange: d.order.time_range ?? null, stopNo: d.stopNo, movable }];
    });
    const depart = trip.planned_depart_at ? mytClock(new Date(trip.planned_depart_at)).nowMinutes : DEFAULT_DEPART_MIN;
    const s = suggestRun(home, stops, depart);
    if (s) out.set(platekey(r.plate), s);
  }
  return out;
}

const kmText = (km: number) => fmtKm(km * 1000);
const clock = (min: number) => { const h = Math.floor(min / 60) % 24; return `${h % 12 || 12}:${String(Math.round(min % 60)).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

/** The compare rows, now against suggested. PURE. */
export function compareRows(now: RunPlan, next: RunPlan): Array<{ label: string; now: string; next: string; better: boolean | null }> {
  const row = (label: string, a: number, b: number, fmt: (v: number) => string) => ({ label, now: fmt(a), next: fmt(b), better: a === b ? null : b < a });
  return [
    row('Distance', now.km, next.km, kmText),
    row('Driving', now.driveMin, next.driveMin, fmtMinutes),
    row('Back at warehouse', now.backMin, next.backMin, clock),
    row('Stops after their slot', now.late, next.late, String),
    row('Fuel', now.km, next.km, (k) => { const f = fuelOf(k); return `${f.litres.toFixed(1)} L · ${formatCurrency(f.rm)}`; }),
  ];
}

export function RouteSuggestModal({ run, suggestion, onClose, onApplied }: {
  run: LorryRunVM; suggestion: RouteSuggestion; onClose: () => void; onApplied: () => void;
}) {
  const approve = useApproveStopOrder();
  const [done, setDone] = useState(false);
  const close = () => { if (!approve.isPending) onClose(); };
  useEscapeLayer(close, true);
  const moved = new Set(suggestion.changes.map((c) => c.ref));
  const saved = suggestion.current.km - suggestion.suggested.km;
  const apply = () => {
    if (!run.trip) return;
    approve.mutate(
      { tripId: run.trip.id, stops: suggestion.changes.map((c) => ({ soDocNo: c.ref, stopNo: c.stopNo })) },
      { onSuccess: () => { setDone(true); onApplied(); } },
    );
  };
  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-ink/20 p-4" onClick={() => { if (!done) close(); }}>
      <div role="dialog" aria-modal="true" aria-label={`Suggested route ${run.plate}`} className="flex max-h-[90vh] w-full max-w-[720px] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-slab" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between border-b border-border p-4">
          <div>
            <div className="text-[15px] font-bold text-ink">Suggested route · {run.plate}</div>
            <div className="text-[12px] text-ink-muted">
              About {kmText(saved)} shorter. Stops only change places inside the same delivery slot; delivered and started stops stay put.
            </div>
          </div>
          <button type="button" onClick={close} disabled={approve.isPending} aria-label="Close" className="rounded-md p-1 text-ink-muted hover:bg-surface-2 hover:text-ink"><X size={18} /></button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="font-mono text-[10px] uppercase tracking-brand text-ink-muted">
                <th className="py-1 text-left font-semibold" />
                <th className="py-1 text-right font-semibold">Now</th>
                <th className="py-1 text-right font-semibold">Suggested</th>
              </tr>
            </thead>
            <tbody>
              {compareRows(suggestion.current, suggestion.suggested).map((r) => (
                <tr key={r.label} className="border-t border-border-subtle">
                  <td className="py-1.5 text-ink-secondary">{r.label}</td>
                  <td className="py-1.5 text-right font-mono tabular-nums text-ink-secondary">{r.now}</td>
                  <td className={`py-1.5 text-right font-mono font-semibold tabular-nums ${r.better === true ? 'text-synced' : r.better === false ? 'text-err' : 'text-ink'}`}>{r.next}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="font-mono text-[10px] uppercase tracking-brand text-ink-muted">
                <th className="py-1 text-left font-semibold">Stop</th>
                <th className="py-1 text-left font-semibold">Slot</th>
                <th className="py-1 text-right font-semibold">Now: no · at stop</th>
                <th className="py-1 text-right font-semibold">Suggested: no · at stop</th>
              </tr>
            </thead>
            <tbody>
              {suggestion.suggested.order.map((ref) => {
                const d = run.docs.find((x) => x.soDocNo === ref);
                const end = windowEndMinutes(d?.order.time_range);
                const eta = (p: RunPlan) => { const m = p.etaMin.get(ref)!; return <span className={end != null && m > end ? 'text-err' : undefined}>{p.order.indexOf(ref) + 1} · {clock(m)}</span>; };
                return (
                  <tr key={ref} className={`border-t border-border-subtle ${moved.has(ref) ? 'font-semibold text-ink' : 'text-ink-secondary'}`}>
                    <td className="max-w-[220px] truncate py-1.5">{d?.customer || ref}</td>
                    <td className="py-1.5">{d?.slotLabel || 'no slot'}</td>
                    <td className="py-1.5 text-right font-mono tabular-nums">{eta(suggestion.current)}</td>
                    <td className="py-1.5 text-right font-mono tabular-nums">{eta(suggestion.suggested)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border p-3">
          <span className="text-[11px] text-ink-muted">Estimates, no map charge: straight line x 1.3 at 35 km/h, 30 min a stop; fuel {FUEL.litresPerKm} L/km at {formatCurrency(FUEL.rmPerLitre)}/L.</span>
          {done ? (
            <Button variant="primary" onClick={onClose}>Done: run order saved</Button>
          ) : (
            <div className="flex shrink-0 gap-2">
              <Button variant="secondary" onClick={close} disabled={approve.isPending}>Not now</Button>
              <Button variant="primary" onClick={apply} disabled={approve.isPending || !run.trip}>{approve.isPending ? 'Saving…' : 'Approve new order'}</Button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
