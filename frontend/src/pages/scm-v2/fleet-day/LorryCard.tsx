import { Printer, Users, QrCode, Phone, Route, AlertTriangle } from 'lucide-react';
import { departLineOf } from './control-room';
import { cn } from '../../../lib/utils';
import { fmtSen } from '../../../../../shared/src/vendor/shared/format';
import { fuelOf } from '../../../vendor/scm/lib/route-suggest';
import { RUN_STATUS_LABEL, progressPct, departureDeltaMin, isDepartLate } from '../../../vendor/scm/lib/fleet-day-cards';
import type { StopEta } from '../../../vendor/scm/lib/live-eta';
import { AT_RISK_REASON_TEXT, type AtRiskReason } from '../../../vendor/scm/lib/at-risk';
import type { GpsArrival } from '../../../vendor/scm/lib/arrival-hint';
import { savingText } from './RouteSuggest';
import { clockMY, actualDepartOf, stopTimes, type LorryRun, type FleetDocRow } from './board-data';
import {
  FAMILY_STYLE, stopTagOf, stopTitleOf, stopRefLineOf, stopAddressOf, slotPillOf, statusPillOf, circleLookOf,
  stopMetaExtras, type CircleLook, type RowState, type StopLocation,
} from './stop-row';

/** The run's state as a small pill: not departed, on the way or completed. */
export function RunStatusPill({ run }: { run: Pick<LorryRun, 'status'> }) {
  const cls =
    run.status === 'COMPLETED' ? 'bg-synced-bg text-synced'
      : run.status === 'ON_THE_WAY' ? 'bg-[#e7eef9] text-[#1f4a8a] dark:bg-[#1b2c47] dark:text-[#a9c7f3]'
        : 'bg-surface-dim text-ink-muted';
  return <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold', cls)}>{RUN_STATUS_LABEL[run.status]}</span>;
}

function CardBtn({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface px-2 text-[12px] text-ink-secondary hover:border-border-strong hover:text-ink"
    >
      {icon}{label}
    </button>
  );
}

const CIRCLE_STYLE: Record<CircleLook, React.CSSProperties> = {
  'open-blue': { borderColor: '#2563eb', borderStyle: 'solid', backgroundColor: '#ffffff', color: '#2563eb' },
  'solid-blue': { borderColor: '#2563eb', borderStyle: 'solid', backgroundColor: '#2563eb', color: '#ffffff' },
  'solid-green': { borderColor: '#15803d', borderStyle: 'solid', backgroundColor: '#15803d', color: '#ffffff' },
  'open-red': { borderColor: '#dc2626', borderStyle: 'solid', backgroundColor: '#ffffff', color: '#dc2626' },
  'dashed-grey': { borderColor: '#8a8f84', borderStyle: 'dashed', backgroundColor: '#ffffff', color: '#5b6056' },
};

/** The stop's run number (the same one its pin carries on the map); the circle's
 *  look says where the stop is (owner-approved redesign 2026-11-18). */
export function StopNo({ no, look }: { no: number | null; look: CircleLook }) {
  return (
    <span
      data-look={look}
      className="flex h-[26px] w-[26px] items-center justify-center rounded-full border-2 text-[11px] font-bold"
      style={CIRCLE_STYLE[look]}
    >
      {no ?? '•'}
    </span>
  );
}

const PILL_CLASS: Record<RowState, string> = {
  scheduled: 'bg-surface-dim text-ink-muted',
  active: 'bg-[#e7eef9] text-[#1f4a8a] dark:bg-[#1b2c47] dark:text-[#a9c7f3]',
  arrived: 'bg-[#e7eef9] text-[#1f4a8a] dark:bg-[#1b2c47] dark:text-[#a9c7f3]',
  done: 'bg-synced-bg text-synced',
  overdue: 'bg-err-bg text-err',
};

function StopTag({ label, bg, fg }: { label: string; bg: string; fg: string }) {
  return (
    <span className="shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-brand" style={{ backgroundColor: bg, color: fg }}>
      {label}
    </span>
  );
}

function StopRow({ d, no, selected, hasRemark, leg, location, siteMin, plannedDepartAt, liveEta, gpsArrival, atRisk, clock, onOpen }: {
  d: FleetDocRow; no: number | null; selected: boolean; hasRemark: boolean; leg: string | null;
  location: StopLocation; siteMin: number | null; plannedDepartAt: string | null; liveEta: StopEta | null; gpsArrival: GpsArrival | null;
  atRisk: AtRiskReason | null; clock: { now: Date; day: string; today: string }; onOpen: () => void;
}) {
  const tag = stopTagOf(d.order);
  const fam = FAMILY_STYLE[tag.family];
  const pill = statusPillOf(d);
  const done = pill.state === 'done';
  const title = stopTitleOf(d);
  const refLine = stopRefLineOf(d);
  const address = stopAddressOf(d);
  const slot = slotPillOf(d.slotLabel);
  const meta = [
    ...(leg ? [{ text: `Google ${leg}`, tone: 'muted' as const }] : []),
    ...stopMetaExtras(d, { ...clock, plannedDepartAt, siteMin, location, liveEta, gpsArrival }),
  ];
  return (
    <button
      type="button"
      onClick={onOpen}
      data-stop={d.soDocNo}
      data-state={pill.state}
      className={cn(
        'grid w-full grid-cols-[28px_minmax(0,1fr)_104px] items-start gap-2.5 border-t border-border-subtle px-3.5 py-2.5 text-left hover:bg-surface-2',
        done && 'bg-surface-2',
        selected && 'bg-primary-soft',
      )}
    >
      <span className="pt-0.5"><StopNo no={no} look={circleLookOf(pill.state, location)} /></span>
      <span className="min-w-0">
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <StopTag label={tag.label} bg={fam.bg} fg={fam.fg} />
          {d.draftDo && <StopTag label="DRAFT DO" bg="#fde8e8" fg="#b42318" />}
          {atRisk && <span className="shrink-0" title={AT_RISK_REASON_TEXT[atRisk]} data-testid="stop-at-risk"><StopTag label="AT RISK" bg="#fde8e8" fg="#b42318" /></span>}
          {hasRemark && <span className="shrink-0 rounded-full bg-accent-soft px-1.5 py-0.5 text-[9px] font-bold text-accent-ink" title="Has dispatch / CS remarks">REMARK</span>}
          <span className={cn('min-w-[8rem] flex-1 basis-0 truncate text-[13px] font-semibold', done ? 'text-ink-muted' : 'text-ink')} title={title}>{title}</span>
        </span>
        {refLine && <span className="block truncate text-[11.5px] text-ink-muted" title={refLine}>{refLine}</span>}
        {address && <span className={cn('block truncate text-[12px]', done ? 'text-ink-muted' : 'text-ink-secondary')} title={address}>{address}</span>}
        <span className="mt-0.5 block truncate text-[11.5px] text-ink-muted">
          {slot && <span className="mr-1 rounded bg-surface-dim px-1.5 py-px text-[10px] font-bold text-ink-secondary" title={d.slotLabel}>{slot}</span>}
          {meta.map((b, i) => (
            <span key={b.text}>
              {i > 0 && ' · '}
              <span className={b.tone === 'err' ? 'font-semibold text-err' : undefined}>{b.text}</span>
            </span>
          ))}
        </span>
      </span>
      <span className="flex flex-col items-end gap-1">
        <span className={cn('whitespace-nowrap rounded-full px-2 py-0.5 text-[10.5px] font-bold', PILL_CLASS[pill.state])} data-testid="stop-pill">{pill.label}</span>
        {d.rowType === 'so' && <span className={cn('font-mono text-[12.5px] font-semibold tabular-nums', done ? 'text-ink-muted' : 'text-ink')}>{fmtSen(d.amountSen)}</span>}
      </span>
    </button>
  );
}

/** One lorry run as a card. `run` carries the full rollup (header); `visibleDocs`
 *  are the filter-row-narrowed drops the list shows, always in run order. */
export function LorryCard({
  run, gpsLeftAt, visibleDocs, filtersActive, searchActive, actionable, focused, selectedKey, remarkKeys, road, legByRef, etaByRef, atRisk, gpsArrivalByRef, mapNoByRef,
  approxRefs, unlocatedRefs, clock, hideDone, onToggleHideDone,
  onFocus, onOpenDoc, onCrew, onRunSheet, onQr, shorter, onSuggest, replanCount, onReplan,
}: {
  run: LorryRun;
  gpsLeftAt: string | null;
  road: string | null;
  legByRef: ReadonlyMap<string, string>;
  etaByRef: ReadonlyMap<string, StopEta>;
  atRisk: ReadonlyMap<string, AtRiskReason>;
  gpsArrivalByRef: ReadonlyMap<string, GpsArrival>;
  mapNoByRef: ReadonlyMap<string, number>;
  approxRefs: ReadonlySet<string>;
  unlocatedRefs: ReadonlySet<string>;
  clock: { now: Date; day: string; today: string };
  hideDone: boolean;
  onToggleHideDone: () => void;
  visibleDocs: FleetDocRow[];
  filtersActive: boolean;
  searchActive: boolean;
  actionable: boolean;
  focused: boolean;
  selectedKey: string | null;
  remarkKeys: Set<string>;
  onFocus: () => void;
  onOpenDoc: (d: FleetDocRow) => void;
  onCrew: () => void;
  onRunSheet: () => void;
  onQr: () => void;
  shorter: { km: number; byRoad: boolean } | null;
  onSuggest: () => void;
  replanCount: number;
  onReplan: () => void;
}) {
  const times = stopTimes(run.docs);
  const doneCount = visibleDocs.filter((d) => d.status === 'done').length;
  const foldDone = hideDone && !searchActive;
  const rows = foldDone ? visibleDocs.filter((d) => d.status !== 'done') : visibleDocs;
  const plannedAt = run.trip?.planned_depart_at ?? null;
  const actualAt = run.trip?.clock_in_at ?? actualDepartOf(run.docs);
  const deltaMin = departureDeltaMin(plannedAt, actualAt);
  const departLate = isDepartLate(deltaMin);
  const r = run.rollup;
  const units = run.docs.reduce((n, d) => n + d.units, 0);
  const relief = run.reliefDrivers;
  const reliefLine = relief.length
    ? `${relief.length === 1 ? 'Relief driver' : 'Relief drivers'}: ${relief.map((d) => `${d.name} (${d.drops} drop${d.drops === 1 ? '' : 's'})`).join(', ')}`
    : null;
  const crewLine = [run.driver2Name ? `Driver 2: ${run.driver2Name}` : null, run.helpers.length ? `Helpers: ${run.helpers.join(', ')}` : null].filter(Boolean).join(' · ');
  const progress = [`${r.delivered}/${r.drops} done`, r.late > 0 ? `${r.late} late` : null, r.drops > 0 ? `${units} unit${units === 1 ? '' : 's'}` : null, fmtSen(r.totalSen)].filter(Boolean) as string[];
  const depart = departLineOf({ actualAt, gpsLeftAt, plannedAt });
  const departText = depart?.text ?? null;
  const atRiskCount = run.docs.filter((d) => atRisk.has(d.soDocNo)).length;

  const plate = (
    <span className="rounded-md bg-ink px-2.5 py-0.5 font-mono text-[17px] font-bold tracking-wider text-white" style={{ borderBottom: `3px solid ${run.color}` }}>
      {run.plate}
    </span>
  );

  return (
    <div
      className={cn('min-w-0 overflow-hidden rounded-lg border bg-surface shadow-stone', focused ? 'border-primary' : 'border-border')}
      style={{ borderTop: `4px solid ${run.color}` }}
    >
      <div className="space-y-1 px-3.5 pb-3 pt-3">
        <div className="flex min-w-0 items-center gap-2">
          {run.docs.length > 0
            ? <button type="button" onClick={onFocus} title="Focus this lorry on the map" className="shrink-0">{plate}</button>
            : <span className="shrink-0">{plate}</span>}
          <RunStatusPill run={run} />
          {atRiskCount > 0 && (
            <span
              data-testid="card-at-risk"
              title="Drops that will likely miss their slot: live ETA after the slot, or still open when the next slot starts"
              className="shrink-0 rounded-full bg-err-bg px-2 py-0.5 text-[10.5px] font-bold text-err"
            >
              {atRiskCount} at risk
            </span>
          )}
          {!actionable && <span className="shrink-0 rounded-full bg-surface-dim px-2 py-0.5 text-[10.5px] font-semibold text-ink-muted">No run yet</span>}
          <span className="flex-1" />
          {run.tripNo && <span className="truncate font-mono text-[11px] text-accent">{run.tripNo}</span>}
        </div>
        <div className="flex min-w-0 items-center gap-3 text-[13.5px]">
          <span className="truncate font-bold text-ink" title={run.driverIc ? `IC ${run.driverIc}` : undefined}>{run.driverName ?? 'No driver assigned'}</span>
          {run.driverPhone && (
            <a href={`tel:${run.driverPhone}`} onClick={(e) => e.stopPropagation()} className="inline-flex shrink-0 items-center gap-1 text-[12px] font-semibold text-primary">
              <Phone size={11} strokeWidth={2} />{run.driverPhone}
            </a>
          )}
        </div>
        {reliefLine && (
          <div data-testid="card-relief-driver" className="truncate text-[12px] font-semibold text-ink" title={`${reliefLine}. Took over this lorry part-way: these drops carry a different driver from the one above.`}>
            {reliefLine}
          </div>
        )}
        {crewLine && <div className="truncate text-[12px] text-ink-secondary" title={crewLine}>{crewLine}</div>}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pt-1 text-[12px]">
          <span className="text-ink-secondary">
            {progress.map((t, i) => (
              <span key={t}>
                {i > 0 && ' · '}
                <span className={i === 0 ? 'font-semibold text-ink' : t.endsWith(' late') ? 'font-semibold text-err' : i === progress.length - 1 ? 'font-mono tabular-nums' : undefined}>{t}</span>
              </span>
            ))}
          </span>
          <span className="ml-auto text-[11.5px] text-ink-muted">
            {departText && <span className={depart?.noTap ? 'font-semibold text-warning-text' : 'text-ink-secondary'}>{departText}</span>}
            {deltaMin != null && deltaMin !== 0 && (
              <span className={departLate ? 'font-semibold text-err' : undefined}> {deltaMin > 0 ? `+${deltaMin} min` : `${deltaMin} min`}</span>
            )}
            {road && <span>{departText ? ' · ' : ''}Google <span className="font-semibold text-ink-secondary">{road}</span></span>}
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-dim">
          <div className="h-full rounded-full bg-synced" style={{ width: `${progressPct(r.delivered, r.drops)}%` }} />
        </div>
        {actionable && shorter != null && (
          <div
            data-testid="card-shorter-route"
            className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-synced/40 bg-synced-bg/60 px-3 py-2"
          >
            <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink">
              <Route size={13} strokeWidth={2} className="shrink-0 text-synced" />
              <span className="font-bold text-primary-ink">Shorter route</span>
              <span className="truncate text-ink-secondary">
                {savingText(shorter)} · est. {fmtSen(Math.round(fuelOf(shorter.km).rm * 100))} fuel
              </span>
            </span>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onSuggest(); }}
              className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-[12px] font-semibold text-white hover:opacity-90"
            >
              Review route
            </button>
          </div>
        )}
      </div>

      {visibleDocs.length === 0 ? (
        <div className="border-t border-border-subtle px-4 py-3 text-[12px] text-ink-muted">
          {filtersActive ? 'No documents match the current filters.' : 'No drops on this run yet.'}
        </div>
      ) : rows.map((d) => (
        <StopRow
          key={d.key}
          d={d}
          no={mapNoByRef.get(d.soDocNo) ?? d.stopNo}
          selected={selectedKey === d.key}
          hasRemark={remarkKeys.has(d.soDocNo)}
          leg={legByRef.get(d.soDocNo) ?? null}
          location={approxRefs.has(d.soDocNo) ? 'approx' : unlocatedRefs.has(d.soDocNo) ? 'none' : 'unknown'}
          siteMin={times.get(d.key)?.siteMin ?? null}
          plannedDepartAt={plannedAt}
          liveEta={etaByRef.get(d.soDocNo) ?? null}
          atRisk={atRisk.get(d.soDocNo) ?? null}
          gpsArrival={gpsArrivalByRef.get(d.soDocNo) ?? null}
          clock={clock}
          onOpen={() => onOpenDoc(d)}
        />
      ))}

      {(doneCount > 0 || actionable) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle bg-surface-2 px-3.5 py-2">
          {doneCount > 0 && (
            <button type="button" onClick={onToggleHideDone} aria-pressed={hideDone} className="text-[12px] font-semibold text-ink-secondary hover:text-ink">
              {hideDone ? `Show done (${doneCount})` : `Hide done (${doneCount})`}
            </button>
          )}
          <span className="flex-1" />
          {actionable && (
            <>
              {replanCount > 0 && <CardBtn icon={<AlertTriangle size={13} strokeWidth={1.75} />} label={`Re-plan at-risk (${replanCount})`} onClick={onReplan} />}
              <CardBtn icon={<Users size={13} strokeWidth={1.75} />} label="Crew" onClick={onCrew} />
              <CardBtn icon={<Printer size={13} strokeWidth={1.75} />} label="Run-sheet" onClick={onRunSheet} />
              <CardBtn icon={<QrCode size={13} strokeWidth={1.75} />} label="QR" onClick={onQr} />
            </>
          )}
        </div>
      )}
    </div>
  );
}
