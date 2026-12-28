import { cn } from '../../../lib/utils';
import { fmtSen } from '../../../../../shared/src/vendor/shared/format';
import type { DayStats } from '../../../vendor/scm/lib/fleet-day-cards';
import type { LiveCounts } from '../../../vendor/scm/lib/live-eta';

type Tone = 'ok' | 'err' | 'default';
type Item = { label: string; value: string | number; tone?: Tone; hint?: string; wide?: boolean };

const toneCls = (tone: Tone | undefined) => cn(
  'font-bold leading-none tabular-nums',
  tone === 'ok' && 'text-synced',
  tone === 'err' && 'text-err',
  (!tone || tone === 'default') && 'text-ink',
);

/** The day's numbers: four headline tiles (Drops / Drops on the way / Delivered / Late), then the smaller live and
 *  money figures (the lorry count is on the fleet ring). A live count is a dash off today or with the map closed; At risk is a dash off today. */
export function FleetDayStats({ stats, live: liveNow, atRisk: atRiskNow }: { stats: DayStats | null; live: LiveCounts | null; atRisk: number | null }) {
  const live = stats ? liveNow : null;
  const atRisk = stats ? atRiskNow : null;
  const liveHint = live ? undefined : 'Live counts need today and the map open';
  const atRiskHint = atRisk == null ? 'At risk is counted for today only'
    : live ? 'Open drops whose live ETA is after the slot, or still open when the next slot on the lorry starts'
      : 'Open drops still open when the next slot on the lorry starts. Open the map to add the live ETA check';
  const headline: Item[] = [
    { label: 'Drops', value: stats?.drops ?? '—' },
    { label: 'Drops on the way', value: stats?.onTheWay ?? '—', hint: 'Stops the driver has started and not finished. The fleet ring counts lorries instead' },
    { label: 'Delivered', value: stats?.delivered ?? '—', tone: 'ok' },
    { label: 'Late', value: stats?.late ?? '—', tone: stats && stats.late > 0 ? 'err' : 'default' },
  ];
  const detail: Item[] = [
    { label: 'Moving', value: live?.moving ?? '—', hint: liveHint ?? 'Lorries with a fresh GPS fix at 5 km/h or more' },
    { label: 'On time', value: live?.onTime ?? '—', tone: live ? 'ok' : 'default', hint: liveHint ?? 'Open drops whose live ETA is inside the promised slot' },
    { label: 'At risk', value: atRisk ?? '—', tone: atRisk ? 'err' : 'default', hint: atRiskHint },
    { label: 'POD rate', value: stats?.podRatePct == null ? '—' : `${stats.podRatePct}%`, tone: stats?.podRatePct === 100 ? 'ok' : 'default' },
    { label: 'Total value', value: stats ? fmtSen(stats.totalSen) : '—', wide: true },
  ];
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        {headline.map((s) => (
          <div key={s.label} title={s.hint} className="flex flex-col gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-3 py-2.5">
            <span className="font-mono text-[10.5px] font-semibold uppercase tracking-brand text-ink-muted">{s.label}</span>
            <span className={cn('text-[26px]', toneCls(s.tone))}>{s.value}</span>
          </div>
        ))}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 px-1">
        {detail.map((s) => (
          <div key={s.label} title={s.hint} className={cn('flex items-baseline justify-between gap-2', s.wide && 'col-span-2')}>
            <dt className="text-[12px] text-ink-secondary">{s.label}</dt>
            <dd className={cn('text-[13px]', toneCls(s.tone))}>{s.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
