import { cn } from '../../../lib/utils';
import { fmtSen } from '../../../../../shared/src/vendor/shared/format';
import type { DayStats } from '../../../vendor/scm/lib/fleet-day-cards';
import type { LiveCounts } from '../../../vendor/scm/lib/live-eta';

type Tone = 'ok' | 'err' | 'default';

/** The day KPI strip: the live Moving / On time counts (null = not live, shown as a dash), At risk (null = not today),
 *  then Lorries / Drops / Delivered / On the way / Late / Total value / POD rate. Cells auto-fit and wrap on a narrow screen. */
export function FleetDayStats({ stats, live, atRisk }: { stats: DayStats; live: LiveCounts | null; atRisk: number | null }) {
  const liveHint = live ? undefined : 'Live counts need today and the map open';
  const atRiskHint = atRisk == null ? 'At risk is counted for today only'
    : live ? 'Open drops whose live ETA is after the slot, or still open when the next slot on the lorry starts'
      : 'Open drops still open when the next slot on the lorry starts. Open the map to add the live ETA check';
  const items: Array<{ label: string; value: string | number; tone?: Tone; hint?: string }> = [
    { label: 'Moving', value: live?.moving ?? '—', hint: liveHint ?? 'Lorries with a fresh GPS fix at 5 km/h or more' },
    { label: 'On time', value: live?.onTime ?? '—', tone: live ? 'ok' : 'default', hint: liveHint ?? 'Open drops whose live ETA is inside the promised slot' },
    { label: 'At risk', value: atRisk ?? '—', tone: atRisk ? 'err' : 'default', hint: atRiskHint },
    { label: 'Lorries', value: stats.lorries },
    { label: 'Drops', value: stats.drops },
    { label: 'Delivered', value: stats.delivered, tone: 'ok' },
    { label: 'On the way', value: stats.onTheWay },
    { label: 'Late', value: stats.late, tone: stats.late > 0 ? 'err' : 'default' },
    { label: 'Total value', value: fmtSen(stats.totalSen) },
    { label: 'POD rate', value: stats.podRatePct == null ? '—' : `${stats.podRatePct}%`, tone: stats.podRatePct === 100 ? 'ok' : 'default' },
  ];
  return (
    <div
      className="grid overflow-hidden rounded-lg border border-border bg-surface shadow-stone"
      style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))' }}
    >
      {items.map((s, i) => (
        <div key={i} title={s.hint} className="flex flex-col gap-1 border-l border-border-subtle px-4 py-3 first:border-l-0">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-brand text-ink-muted">{s.label}</span>
          <span
            className={cn(
              'text-[20px] font-bold leading-none tabular-nums',
              s.tone === 'ok' && 'text-synced',
              s.tone === 'err' && 'text-err',
              (!s.tone || s.tone === 'default') && 'text-ink',
            )}
          >
            {s.value}
          </span>
        </div>
      ))}
    </div>
  );
}
