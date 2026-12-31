import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { LoadFailed } from '../../../components/LoadFailed';
import type { AttentionRow, Availability, FleetSplit, ProgressRow } from './control-room';
import { RunStatusPill } from './LorryCard';
import type { FleetDocRow } from './board-data';
import type { DayLoad, ListRead } from './useLastMileDay';

/** The one line a panel shows in place of its rows: still loading, could not load, or nothing there. */
export function DayListMessage({ load, empty, failed, onRetry }: { load: DayLoad; empty: string; failed: string; onRetry: () => void }) {
  if (load === 'failed') return <LoadFailed text={failed} onRetry={onRetry} className="p-2 text-center" />;
  return <p className="p-2 text-center text-[12.5px] text-ink-muted">{load === 'loading' ? 'Loading the day…' : empty}</p>;
}

/** One titled block of the Last Mile board: heading, optional count ("—" while it is not known) and right-side controls, then the body. */
export function BoardPanel({
  title, count, tone, right, children, className,
}: {
  title: string;
  count: number | '—' | null;
  tone: 'default' | 'warn' | 'err';
  right: ReactNode | null;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('rounded-lg border border-border bg-surface shadow-stone', className)}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-2.5">
        <h2 className="flex items-center gap-2 text-[14px] font-bold text-ink">
          <span className="h-3.5 w-[3px] rounded-full bg-accent" />
          {title}
          {count != null && (
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums',
                tone === 'err' && count !== '—' && count > 0 ? 'bg-err-bg text-err'
                  : tone === 'warn' && count !== '—' && count > 0 ? 'bg-warning-bg text-warning-text'
                    : 'bg-surface-2 text-ink-secondary',
              )}
            >
              {count}
            </span>
          )}
        </h2>
        {right}
      </header>
      <div className="p-3">{children}</div>
    </section>
  );
}

const SPLIT: Array<{ key: keyof Omit<FleetSplit, 'total'>; label: string; stroke: string; dot: string }> = [
  { key: 'onTheWay', label: 'On the way', stroke: 'stroke-accent', dot: 'bg-accent' },
  { key: 'completed', label: 'Completed', stroke: 'stroke-synced', dot: 'bg-synced' },
  { key: 'notDeparted', label: 'Not departed', stroke: 'stroke-ink-muted', dot: 'bg-ink-muted' },
  { key: 'noJobs', label: 'No jobs', stroke: 'stroke-border', dot: 'bg-border' },
];

/** The fleet ring: how many of the day's lorries are out, done, waiting to leave, or carry no job; "—" while the day is not known. */
export function FleetRing({ split }: { split: FleetSplit | null }) {
  const working = split ? split.total - split.noJobs : null;
  let offset = 0;
  return (
    <div className="flex items-center gap-4">
      <svg viewBox="0 0 42 42" className="h-[84px] w-[84px] shrink-0" role="img" aria-label={split ? `${working} of ${split.total} lorries have jobs` : 'Lorries with jobs: not known'}>
        <circle cx="21" cy="21" r="15.9" fill="none" strokeWidth="5" className="stroke-surface-2" />
        {split != null && split.total > 0 && SPLIT.map((s) => {
          const pct = (split[s.key] / split.total) * 100;
          const el = pct > 0 ? (
            <circle
              key={s.key} cx="21" cy="21" r="15.9" fill="none" strokeWidth="5" className={s.stroke}
              strokeDasharray={`${pct} ${100 - pct}`} strokeDashoffset={-offset} transform="rotate(-90 21 21)" pathLength={100}
            />
          ) : null;
          offset += pct;
          return el;
        })}
        <text x="21" y="20.5" textAnchor="middle" className="fill-ink text-[8px] font-bold">{split ? `${working}/${split.total}` : '—'}</text>
        <text x="21" y="26.5" textAnchor="middle" className="fill-ink-muted text-[4px]">with jobs</text>
      </svg>
      <ul className="min-w-0 flex-1 space-y-1 text-[12px]">
        {SPLIT.map((s) => (
          <li key={s.key} className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-ink-secondary"><span className={cn('h-2 w-2 rounded-sm', s.dot)} />{s.label}</span>
            <span className="font-bold tabular-nums text-ink">{split ? split[s.key] : '—'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Late and at-risk drops as one short list; a row opens the order drawer. */
export function AttentionList({ rows, load, onRetry, onOpen }: {
  rows: AttentionRow[]; load: DayLoad; onRetry: () => void; onOpen: (doc: FleetDocRow) => void;
}) {
  if (rows.length === 0) {
    return <DayListMessage load={load} empty="Nothing is late or at risk." failed="Couldn't load this list." onRetry={onRetry} />;
  }
  return (
    <ul className="divide-y divide-border-subtle">
      {rows.map((r) => (
        <li key={r.doc.key}>
          <button type="button" onClick={() => onOpen(r.doc)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded px-2 py-2 text-left hover:bg-surface-2">
            <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold', r.kind === 'late' ? 'bg-err-bg text-err' : 'bg-warning-bg text-warning-text')}>
              <AlertTriangle size={11} strokeWidth={2} />{r.kind === 'late' ? 'Late' : 'At risk'}
            </span>
            <span className="font-mono text-[12px] font-semibold text-ink">{r.doc.doNumber ?? r.doc.soDocNo}</span>
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">{r.doc.customer}</span>
            <span className="text-[11.5px] text-ink-secondary">{[r.plate, r.doc.slotLabel].filter(Boolean).join(' · ')}</span>
            <span className="w-full text-[11.5px] text-ink-muted sm:w-auto">{r.why}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function FreeGroup({ label, count, children }: { label: string; count: number | '—'; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 font-mono text-[10.5px] font-semibold uppercase tracking-brand text-ink-muted">{label} · {count}</div>
      {children}
    </div>
  );
}

function Chips({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <p className="text-[12px] text-ink-muted">{empty}</p>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((t) => <span key={t} className="rounded-md border border-border bg-surface-2 px-2 py-1 text-[12px] font-semibold text-ink">{t}</span>)}
    </div>
  );
}

const Waiting = ({ text }: { text: string }) => <p className="text-[12px] text-ink-muted">{text}</p>;

type FreeLists = Record<'drivers' | 'helpers' | 'lorries', ListRead>;

const CREW_MISSING = {
  drivers: "Couldn't load the driver list. Some drivers on leave may be missing.",
  helpers: "Couldn't load the helper list. Some helpers on leave may be missing.",
  both: "Couldn't load the driver and helper lists. Some crew on leave may be missing.",
};

function OnLeave({ rows, drivers, helpers }: { rows: Availability['onLeave']; drivers: ListRead; helpers: ListRead }) {
  const missing = drivers.load === 'failed' ? (helpers.load === 'failed' ? 'both' : 'drivers') : helpers.load === 'failed' ? 'helpers' : null;
  const loading = drivers.load === 'loading' || helpers.load === 'loading';
  return (
    <div className="space-y-1.5">
      {rows.length > 0 && (
        <ul className="space-y-1">
          {rows.map((c) => (
            <li key={c.key} className="flex items-center justify-between gap-2 text-[12px]">
              <span className="text-ink">{c.name} <span className="text-ink-muted">· {c.role}</span></span>
              <span className="text-warning-text">{c.note}</span>
            </li>
          ))}
        </ul>
      )}
      {missing ? (
        <LoadFailed text={CREW_MISSING[missing]} onRetry={() => { for (const r of [drivers, helpers]) if (r.load === 'failed') r.retry(); }} />
      ) : loading ? (
        <Waiting text="Loading…" />
      ) : rows.length === 0 ? (
        <Waiting text="Nobody is on leave." />
      ) : null}
    </div>
  );
}

/** What is still free for the day: own lorries with no job, drivers on no trip, and the crew on leave.
 *  Nobody is listed as free, and nobody as not on leave, until the day and the lists it is read from have loaded. */
export function AvailableList({ data, load, onRetry, leaveLoad, onRetryLeave, lists }: {
  data: Availability; load: DayLoad; onRetry: () => void; leaveLoad: DayLoad; onRetryLeave: () => void; lists: FreeLists;
}) {
  const { drivers, helpers, lorries } = lists;
  const known = load === 'ready';
  const lorriesKnown = known && lorries.load === 'ready';
  const driversKnown = known && drivers.load === 'ready';
  const leaveKnown = leaveLoad === 'ready' && drivers.load === 'ready' && helpers.load === 'ready';
  return (
    <div className="space-y-3.5 p-1">
      <FreeGroup label="Lorries with no job" count={lorriesKnown ? data.idlePlates.length : '—'}>
        {load === 'failed' ? <LoadFailed text="Couldn't load this day's jobs. Some lorries may be busy." onRetry={onRetry} />
          : !known ? <Waiting text="Loading the day…" />
            : lorries.load === 'failed' ? <LoadFailed text="Couldn't load the lorry list." onRetry={lorries.retry} />
              : lorriesKnown ? <Chips items={data.idlePlates} empty="Every own lorry has a job." />
                : <Waiting text="Loading…" />}
      </FreeGroup>
      <FreeGroup label="Drivers free" count={driversKnown ? data.freeDrivers.length : '—'}>
        {!known ? <Waiting text="Not known until the jobs load." />
          : drivers.load === 'failed' ? <LoadFailed text="Couldn't load the driver list." onRetry={drivers.retry} />
            : driversKnown ? <Chips items={data.freeDrivers} empty="Every driver is on a trip." />
              : <Waiting text="Loading…" />}
      </FreeGroup>
      <FreeGroup label="On leave" count={leaveKnown ? data.onLeave.length : '—'}>
        {leaveLoad === 'failed' ? (
          <LoadFailed text={driversKnown ? "Couldn't load who is on leave. Some drivers above may be on leave." : "Couldn't load who is on leave."} onRetry={onRetryLeave} />
        ) : leaveLoad === 'loading' ? (
          <Waiting text="Loading…" />
        ) : (
          <OnLeave rows={data.onLeave} drivers={drivers} helpers={helpers} />
        )}
      </FreeGroup>
    </div>
  );
}

/** Each working lorry as one line: plate, state, how many drops are done and how many are late; a line shows that lorry alone on the map. */
export function LorryProgressList({ rows, load, onRetry, focusedKey, onPick }: {
  rows: ProgressRow[]; load: DayLoad; onRetry: () => void; focusedKey: string | null; onPick: (plateKey: string) => void;
}) {
  if (rows.length === 0) {
    return <DayListMessage load={load} empty="No lorry has a job on this day." failed="Couldn't load the lorries." onRetry={onRetry} />;
  }
  return (
    <ul className="space-y-0.5">
      {rows.map((r) => (
        <li key={r.plateKey}>
          <button
            type="button" onClick={() => onPick(r.plateKey)} aria-pressed={focusedKey === r.plateKey}
            title={focusedKey === r.plateKey ? 'Show every lorry on the map' : 'Show only this lorry on the map'}
            className={cn('w-full rounded px-2 py-1.5 text-left hover:bg-surface-2', focusedKey === r.plateKey && 'bg-accent/10')}
          >
            <span className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.color }} />
              <span className="w-[74px] shrink-0 font-mono text-[12.5px] font-bold text-ink">{r.plate}</span>
              <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-2">
                <span className={cn('block h-full rounded-full', r.late > 0 ? 'bg-err' : 'bg-synced')} style={{ width: `${r.pct}%` }} />
              </span>
              <span className={cn('w-9 shrink-0 text-right text-[11.5px] font-semibold tabular-nums', r.late > 0 ? 'text-err' : 'text-ink-secondary')} title={r.late > 0 ? `${r.late} late` : undefined}>{r.delivered}/{r.drops}</span>
              <RunStatusPill run={r} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
