// Lorry Capacity › one lorry-day, plan against what happened, stop by stop (owner 2026-12-09, TMS gap 6).
// Read only while open (useDayStops); the ETA is worked out from the kept Google legs, no map call.
import { useMemo } from 'react';
import { ResizableDrawer } from '../../components/ResizableDrawer';
import { FigureTable, type Figure } from '../../components/scm-v2/FigureTable';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { instantToMytLocal } from '../../vendor/scm/lib/dates';
import { useDayStops } from '../../vendor/scm/lib/lorry-routes-queries';
import { planVsActual, type PlanVsActualRow } from '../../vendor/scm/lib/plan-vs-actual';

const dash = '—';
const clock = (iso: string | null) => (iso ? instantToMytLocal(iso).slice(11, 16) : dash);

function Late({ r }: { r: PlanVsActualRow }) {
  if (r.lateMin == null) return <span className="text-ink-muted">{dash}</span>;
  const basis = r.lateVs === 'window' ? "against the end of the agreed time" : 'against the expected time';
  if (r.lateMin <= 0) return <span className="text-synced" title={`On time, ${basis}`}>On time</span>;
  return <span className="font-semibold text-err" title={`Late, ${basis}`}>{r.lateMin} min{r.lateVs === 'eta' ? ' after expected' : ''}</span>;
}

const STOP_FIGURES: Array<Figure<PlanVsActualRow>> = [
  { k: 'so', label: 'Stop', left: true, phone: 'name', cell: (r) => r.ref },
  { k: 'window', label: 'Agreed time', left: true, phone: 'line', cell: (r) => r.timeRange?.trim() || dash, say: (r) => (r.timeRange?.trim() ? `Agreed ${r.timeRange.trim()}` : null) },
  { k: 'eta', label: 'Expected', phone: 'line', cell: (r) => clock(r.etaAt), say: (r) => (r.etaAt ? `Expected ${clock(r.etaAt)}` : null) },
  { k: 'arrived', label: 'Arrived', phone: 'line', cell: (r) => clock(r.arrivedAt), say: (r) => (r.arrivedAt ? `Arrived ${clock(r.arrivedAt)}` : 'Not there yet') },
  { k: 'late', label: 'Late', phone: 'main', cell: (r) => <Late r={r} /> },
];

export function LorryDayPlanCard({ date, lorryId, plate, onClose }: { date: string; lorryId: string; plate: string; onClose: () => void }) {
  const q = useDayStops(date, lorryId);
  const rows = useMemo(() => planVsActual(date, q.data?.stops ?? []), [date, q.data]);
  const late = rows.filter((r) => (r.lateMin ?? 0) > 0).length;
  return (
    <ResizableDrawer onClose={onClose} title={`Planned and actual · ${plate}`} subtitle={`${fmtDate(date)} · ${rows.length} stop${rows.length === 1 ? '' : 's'}${late ? ` · ${late} late` : ''}`}
      storageKey="lorry-day-plan-width" defaultWidth={760} ariaLabel={`Planned and actual, ${plate}, ${date}`}>
      <div className="p-3">
        <p className="mb-2 text-[12px] text-ink-secondary">Late means after the end of the agreed time. A stop without an agreed time is compared with when the crew was expected.</p>
        {q.isLoading ? <p role="status" className="py-6 text-center text-[12.5px] text-ink-muted">Loading the stops…</p>
          : q.error ? <p role="alert" className="py-6 text-center text-[12.5px] text-err">Could not load: {q.error instanceof Error ? q.error.message : String(q.error)}</p>
          : <FigureTable rows={rows} figures={STOP_FIGURES} rowKey={(r) => r.ref} onRow={null} rowAction={null} sort={null} first={30} empty="No sales-order stops on this run." />}
      </div>
    </ResizableDrawer>
  );
}
