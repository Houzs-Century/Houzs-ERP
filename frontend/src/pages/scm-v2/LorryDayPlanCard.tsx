// Lorry Capacity › one lorry-day, plan against what happened, stop by stop (owner 2026-12-09, TMS gap 6).
// Read only while open (useDayStops); the ETA is worked out from the kept Google legs, no map call.
import { useMemo } from 'react';
import { ResizableDrawer } from '../../components/ResizableDrawer';
import { Th, Td } from '../../components/scm-v2/OverviewKit';
import { instantToMytLocal } from '../../vendor/scm/lib/dates';
import { LIVE_ETA } from '../../vendor/scm/lib/live-eta';
import { useDayStops } from '../../vendor/scm/lib/lorry-routes-queries';
import { planVsActual, type PlanVsActualRow } from '../../vendor/scm/lib/plan-vs-actual';

const dash = '—';
const clock = (iso: string | null) => (iso ? instantToMytLocal(iso).slice(11, 16) : dash);

function Late({ r }: { r: PlanVsActualRow }) {
  if (r.lateMin == null) return <span className="text-ink-muted">{dash}</span>;
  const basis = r.lateVs === 'window' ? "against the window's end" : 'against the ETA at departure';
  if (r.lateMin <= 0) return <span className="text-synced" title={`On time, ${basis}`}>On time</span>;
  return <span className="font-semibold text-err" title={`Late, ${basis}`}>{r.lateMin} min{r.lateVs === 'eta' ? ' (vs ETA)' : ''}</span>;
}

export function LorryDayPlanCard({ date, lorryId, plate, onClose }: { date: string; lorryId: string; plate: string; onClose: () => void }) {
  const q = useDayStops(date, lorryId);
  const rows = useMemo(() => planVsActual(date, q.data?.stops ?? []), [date, q.data]);
  const late = rows.filter((r) => (r.lateMin ?? 0) > 0).length;
  return (
    <ResizableDrawer onClose={onClose} title={`Plan vs actual · ${plate}`} subtitle={`${date} · ${rows.length} stop${rows.length === 1 ? '' : 's'}${late ? ` · ${late} late` : ''}`}
      storageKey="lorry-day-plan-width" defaultWidth={760} ariaLabel={`Plan vs actual, ${plate}, ${date}`}>
      <div className="p-3">
        <p className="mb-2 text-[12px] text-ink-secondary">
          ETA at departure: from the crew's first "on the way", Google's drive into each stop, {LIVE_ETA.siteMin} min at each stop, and waiting for a window to open.
          Late: arrived after the window's end; a stop with no window is read against its ETA.
        </p>
        {q.isLoading ? <p role="status" className="py-6 text-center text-[12.5px] text-ink-muted">Loading the stops…</p>
          : q.error ? <p role="alert" className="py-6 text-center text-[12.5px] text-err">Could not load: {q.error instanceof Error ? q.error.message : String(q.error)}</p>
          : rows.length === 0 ? <p className="py-6 text-center text-[12.5px] text-ink-muted">No sales-order stops on this run.</p>
          : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <thead className="bg-surface"><tr>
                  <Th left>#</Th><Th left>SO</Th><Th left>Planned window</Th><Th>ETA at departure</Th><Th>Arrived</Th><Th>Late</Th><Th left>Reason</Th>
                </tr></thead>
                <tbody>{rows.map((r, i) => (
                  <tr key={r.ref}>
                    <Td left>{i + 1}</Td>
                    <Td left>{r.ref}</Td>
                    <Td left>{r.timeRange?.trim() || dash}</Td>
                    <Td>{clock(r.etaAt)}</Td>
                    <Td>{clock(r.arrivedAt)}</Td>
                    <Td><Late r={r} /></Td>
                    {/* shortcut: blank until the failed-stop reason (TMS gap 5) is stored; read it into DayStop then. */}
                    <Td left className="text-ink-muted">{dash}</Td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
      </div>
    </ResizableDrawer>
  );
}
