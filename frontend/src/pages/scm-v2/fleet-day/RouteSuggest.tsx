import { useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from '../../../components/Button';
import type { MapLatLng } from '../../../vendor/scm/lib/delivery-map-model';
import { mytClock, windowEndMinutes } from '../../../vendor/scm/lib/delivery-stop-status';
import { DEFAULT_DEPART_MIN, FUEL, fuelOf, suggestRun, type PlanStop, type RouteSuggestion, type RunPlan } from '../../../vendor/scm/lib/route-suggest';
import { useApproveStopOrder, useRecordRouteDecision, type RouteEstimate } from '../../../vendor/scm/lib/trips-queries';
import { writeFailedAs } from '../../../vendor/scm/lib/mutation-error';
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

/** A message for each customer whose stop moved, for the office to send by hand: nothing here sends it. PURE. */
export function customerDrafts(run: LorryRunVM, suggestion: RouteSuggestion, date: string): Array<{ ref: string; customer: string; phone: string | null; text: string }> {
  return suggestion.changes.flatMap((c) => {
    const d = run.docs.find((x) => x.soDocNo === c.ref);
    const at = suggestion.suggested.etaMin.get(c.ref);
    if (!d || at == null) return [];
    const name = d.customer || 'there';
    const slot = d.slotLabel ? ` (your slot ${d.slotLabel})` : '';
    return [{
      ref: c.ref, customer: d.customer || c.ref, phone: d.phone,
      text: `Hi ${name}, this is Houzs delivery. Your order ${c.ref} on ${date} is now planned for about ${clock(at)}${slot}. Please reply if that time does not suit you.`,
    }];
  });
}

export function RouteSuggestModal({ run, suggestion, date, onClose, onApplied }: {
  run: LorryRunVM; suggestion: RouteSuggestion; date: string; onClose: () => void; onApplied: () => void;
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
  const [copied, setCopied] = useState<Set<string>>(new Set());
  const close = () => { if (!busy) onClose(); };
  useEscapeLayer(close, true);
  const moved = new Set(suggestion.changes.map((c) => c.ref));
  const saved = suggestion.current.km - suggestion.suggested.km;
  const apply = () => {
    const tripId = run.trip?.id;
    if (!tripId) return;
    approve.mutate(
      { tripId, stops: suggestion.changes.map((c) => ({ soDocNo: c.ref, stopNo: c.stopNo })), record: estimate },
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
          <button type="button" onClick={close} disabled={busy} aria-label="Close" className="rounded-md p-1 text-ink-muted hover:bg-surface-2 hover:text-ink"><X size={18} /></button>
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
        {done && (
          <div className="space-y-2 border-t border-border bg-surface-2 p-4">
            <div className="text-[12.5px] text-ink"><span className="font-semibold">Driver:</span> {run.driverName ?? 'the driver'}'s run sheet now shows the new order ({suggestion.changes.length} stops renumbered) the next time the phone refreshes.</div>
            <div className="font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Customer messages: drafted, not sent</div>
            {customerDrafts(run, suggestion, date).map((m) => (
              <div key={m.ref} className="rounded-md border border-border bg-surface p-2">
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-semibold text-ink">{m.customer}{m.phone ? ` · ${m.phone}` : ' · no phone'}</span>
                  <button type="button" className="text-[12px] font-semibold text-primary" onClick={() => { navigator.clipboard.writeText(m.text).then(() => setCopied((c) => new Set(c).add(m.ref)), writeFailedAs('The message was not copied')); }}>{copied.has(m.ref) ? 'Copied' : 'Copy'}</button>
                </div>
                <p className="mt-1 select-all text-[12px] text-ink-secondary">{m.text}</p>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between gap-2 border-t border-border p-3">
          <span className="text-[11px] text-ink-muted">Estimates, no map charge: straight line x 1.3 at 35 km/h, 30 min a stop; fuel {FUEL.litresPerKm} L/km at {formatCurrency(FUEL.rmPerLitre)}/L.</span>
          {done ? (
            <Button variant="primary" onClick={onClose}>Done: run order saved</Button>
          ) : (
            <div className="flex shrink-0 gap-2">
              <Button variant="secondary" onClick={decline} disabled={busy}>Decline</Button>
              <Button variant="primary" onClick={apply} disabled={busy || !run.trip}>{approve.isPending ? 'Saving…' : 'Approve new order'}</Button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
