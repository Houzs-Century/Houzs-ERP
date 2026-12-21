import { useRouteDecisions, type RouteDecision } from '../../../vendor/scm/lib/trips-queries';
import { clockMY } from './board-data';

/** "SO-2, SO-1, SO-3": the stops in the order decided, moved ones marked. PURE. */
export function orderText(d: Pick<RouteDecision, 'before_order' | 'after_order'>): string {
  return d.after_order.map((ref, i) => (d.before_order[i] === ref ? ref : `${ref}*`)).join(', ');
}

/** "Approved", "Declined", or "Moved to VQE 1234" for a Re-plan move off this lorry. PURE. */
export function decisionText(d: Pick<RouteDecision, 'decision' | 'to_plate'>): string {
  return d.decision === 'MOVED' ? `Moved to ${d.to_plate ?? 'another lorry'}` : d.decision === 'APPROVED' ? 'Approved' : 'Declined';
}

/** Route decisions tab: every suggested route approved or declined, and every Re-plan move, on the day, newest first. */
export function RouteDecisionsTab({ date }: { date: string }) {
  const q = useRouteDecisions(date);
  if (q.isLoading) return <p className="p-4 text-[13px] text-ink-muted">Loading route decisions…</p>;
  if (q.error) return <p className="rounded-md border border-err/40 bg-err-bg p-4 text-[13px] text-err">Could not load route decisions. {q.error instanceof Error ? q.error.message : ''}</p>;
  const rows = q.data ?? [];
  if (rows.length === 0) return <p className="rounded-md border border-border bg-surface p-4 text-[12.5px] text-ink-muted">No route was approved, declined or re-planned on {date}.</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface">
      <table className="w-full text-[12.5px]">
        <thead>
          <tr className="border-b border-border font-mono text-[10px] uppercase tracking-brand text-ink-muted">
            {['Time', 'Lorry', 'Decision', 'By', 'Km before -> after', 'Late before -> after', 'Order decided (* = moved)'].map((h) => <th key={h} className="px-3 py-2 text-left font-semibold">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.id} className="border-b border-border-subtle last:border-0">
              <td className="px-3 py-2 font-mono tabular-nums">{clockMY(d.decided_at)}</td>
              <td className="px-3 py-2 font-mono font-semibold">{d.plate ?? '-'}</td>
              <td className={`px-3 py-2 font-semibold ${d.decision === 'DECLINED' ? 'text-ink-muted' : 'text-synced'}`}>{decisionText(d)}</td>
              <td className="px-3 py-2">{d.decided_by_name ?? '-'}</td>
              <td className="px-3 py-2 font-mono tabular-nums">{Number(d.km_before).toFixed(1)} -&gt; {Number(d.km_after).toFixed(1)}</td>
              <td className="px-3 py-2 font-mono tabular-nums">{d.late_before} -&gt; {d.late_after}</td>
              <td className="px-3 py-2 text-ink-secondary">{orderText(d)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
