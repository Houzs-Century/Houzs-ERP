import { useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from '../../../components/Button';
import type { MapLatLng } from '../../../vendor/scm/lib/delivery-map-model';
import { mytClock } from '../../../vendor/scm/lib/delivery-stop-status';
import { DEFAULT_DEPART_MIN, suggestRun, type PlanStop, type RouteSuggestion } from '../../../vendor/scm/lib/route-suggest';
import { useApproveStopOrder } from '../../../vendor/scm/lib/trips-queries';
import { fmtKm } from '../../../vendor/scm/lib/lorry-routes-queries';
import { useEscapeLayer } from '../../../lib/escapeStack';
import { platekey, type LorryRunVM } from './vm';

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

export function RouteSuggestModal({ run, suggestion, onClose, onApplied }: {
  run: LorryRunVM; suggestion: RouteSuggestion; onClose: () => void; onApplied: () => void;
}) {
  const approve = useApproveStopOrder();
  const [done, setDone] = useState(false);
  const close = () => { if (!approve.isPending) onClose(); };
  useEscapeLayer(close, true);
  const label = (ref: string) => {
    const d = run.docs.find((x) => x.soDocNo === ref);
    return d ? `${d.customer || ref} · ${d.slotLabel || 'no slot'}` : ref;
  };
  const moved = new Set(suggestion.changes.map((c) => c.ref));
  const saved = suggestion.current.km - suggestion.suggested.km;
  const apply = () => {
    if (!run.trip) return;
    approve.mutate(
      { tripId: run.trip.id, stops: suggestion.changes.map((c) => ({ soDocNo: c.ref, stopNo: c.stopNo })) },
      { onSuccess: () => { setDone(true); onApplied(); } },
    );
  };
  const list = (order: string[]) => (
    <ol className="space-y-1">
      {order.map((ref, i) => (
        <li key={ref} className={`flex gap-2 text-[12.5px] ${moved.has(ref) ? 'font-semibold text-ink' : 'text-ink-secondary'}`}>
          <span className="w-5 shrink-0 text-right font-mono text-ink-muted">{i + 1}</span>
          <span className="truncate">{label(ref)}</span>
        </li>
      ))}
    </ol>
  );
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
        <div className="grid flex-1 grid-cols-2 gap-4 overflow-y-auto p-4">
          <div>
            <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Now · {kmText(suggestion.current.km)}</div>
            {list(suggestion.current.order)}
          </div>
          <div>
            <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Suggested · {kmText(suggestion.suggested.km)}</div>
            {list(suggestion.suggested.order)}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border p-3">
          <span className="text-[11px] text-ink-muted">Distances are straight-line x 1.3, no map charge.</span>
          {done ? (
            <Button variant="primary" onClick={onClose}>Done: run order saved</Button>
          ) : (
            <div className="flex gap-2">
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
