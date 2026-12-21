import { glideMetres } from '../../../vendor/scm/lib/last-mile-map-model';
import { findCrewLeave, crewLeaveLabel, type CrewLeaveRow } from '../../../vendor/shared/crew-leave';
import type { AtRiskReason } from '../../../vendor/scm/lib/at-risk';
import { AT_RISK_REASON_TEXT } from '../../../vendor/scm/lib/at-risk';
import { clockMY, type FleetDocRow, type LorryRun } from './board-data';

export type FleetSplit = { onTheWay: number; completed: number; notDeparted: number; noJobs: number; total: number };

/** How the day's lorries split by run state; a lorry with no drops counts as "no jobs". */
export function fleetSplitOf(runs: readonly Pick<LorryRun, 'status' | 'rollup'>[]): FleetSplit {
  const out: FleetSplit = { onTheWay: 0, completed: 0, notDeparted: 0, noJobs: 0, total: runs.length };
  for (const r of runs) {
    if (r.rollup.drops === 0) out.noJobs += 1;
    else if (r.status === 'COMPLETED') out.completed += 1;
    else if (r.status === 'ON_THE_WAY') out.onTheWay += 1;
    else out.notDeparted += 1;
  }
  return out;
}

export type AttentionRow = { doc: FleetDocRow; plate: string | null; kind: 'late' | 'at-risk'; why: string };

/** The drops that need a person today: late ones first, then the open ones at risk of missing their slot. */
export function attentionRowsOf(
  runs: readonly Pick<LorryRun, 'plate' | 'docs'>[],
  atRisk: ReadonlyMap<string, AtRiskReason>,
): AttentionRow[] {
  const rows: AttentionRow[] = [];
  for (const r of runs) {
    for (const d of r.docs) {
      if (d.late) rows.push({ doc: d, plate: r.plate, kind: 'late', why: d.lateReason ?? 'Past its slot' });
      else {
        const why = atRisk.get(d.soDocNo);
        if (why) rows.push({ doc: d, plate: r.plate, kind: 'at-risk', why: AT_RISK_REASON_TEXT[why] });
      }
    }
  }
  return rows.sort((a, b) => Number(b.kind === 'late') - Number(a.kind === 'late'));
}

type CrewMaster = { id: string; name: string; active?: boolean | null };
export type CrewLine = { key: string; name: string; role: 'Driver' | 'Helper'; note: string };
export type Availability = { idlePlates: string[]; freeDrivers: string[]; onLeave: CrewLine[] };

/** Which own lorries carry no job, which active drivers are on no trip and not on leave, and who is on leave that day. */
export function availabilityOf(input: {
  runs: readonly Pick<LorryRun, 'plate' | 'isInternal' | 'rollup'>[];
  trips: readonly { driver?: { id: string } | null }[];
  drivers: readonly CrewMaster[];
  helpers: readonly CrewMaster[];
  leave: readonly CrewLeaveRow[] | undefined;
  date: string;
}): Availability {
  const { runs, trips, drivers, helpers, leave, date } = input;
  const used = new Set(trips.map((t) => t.driver?.id).filter((id): id is string => !!id));
  const onLeave: CrewLine[] = [];
  const freeDrivers: string[] = [];
  for (const d of drivers) {
    if (d.active === false) continue;
    const note = crewLeaveLabel(findCrewLeave(leave, 'driver', d.id, date));
    if (note) onLeave.push({ key: `d:${d.id}`, name: d.name, role: 'Driver', note });
    else if (!used.has(d.id)) freeDrivers.push(d.name);
  }
  for (const h of helpers) {
    if (h.active === false) continue;
    const note = crewLeaveLabel(findCrewLeave(leave, 'helper', h.id, date));
    if (note) onLeave.push({ key: `h:${h.id}`, name: h.name, role: 'Helper', note });
  }
  return {
    idlePlates: runs.filter((r) => r.isInternal && r.rollup.drops === 0).map((r) => r.plate),
    freeDrivers,
    onLeave,
  };
}

/** How far from where its day began a lorry must be before its GPS says it has left, in metres. */
export const GPS_LEFT_M = 500;

/** When the lorry's GPS first shows it away from where its day began, or null when it never moved off.
 *  A driver who never taps Depart still shows as out on the road (owner 2026-12-15). PURE. */
export function gpsLeftAt(fixes: ReadonlyArray<{ lat: number; lng: number; recorded_at: string }>): string | null {
  const first = fixes.at(0);
  if (first === undefined) return null;
  return fixes.find((f) => glideMetres(first, f) > GPS_LEFT_M)?.recorded_at ?? null;
}

export type DepartLine = { text: string; noTap: boolean };

/** When a lorry left, in words: the driver's Depart tap first, else the time its GPS left (flagged, no tap was made),
 *  else the planned time; null when none is known. PURE. */
export function departLineOf(times: { actualAt: string | null; gpsLeftAt: string | null; plannedAt: string | null }): DepartLine | null {
  if (times.actualAt) return { text: `Left ${clockMY(times.actualAt)}`, noTap: false };
  if (times.gpsLeftAt) return { text: `GPS left ${clockMY(times.gpsLeftAt)} · no Depart tap`, noTap: true };
  return times.plannedAt ? { text: `Plan ${clockMY(times.plannedAt)}`, noTap: false } : null;
}

export type ProgressRow = { plateKey: string; plate: string; color: string; status: LorryRun['status']; delivered: number; drops: number; late: number; pct: number };

/** One line per lorry that carries drops, for the progress list: lorries with a late drop first, then the least finished. PURE. */
export function progressRowsOf(
  runs: readonly Pick<LorryRun, 'plate' | 'status' | 'rollup'>[],
  plateKeyOf: (plate: string) => string,
  colorOf: (plateKey: string) => string,
): ProgressRow[] {
  return runs
    .filter((r) => r.rollup.drops > 0)
    .map((r) => {
      const plateKey = plateKeyOf(r.plate);
      return {
        plateKey, plate: r.plate, color: colorOf(plateKey), status: r.status,
        delivered: r.rollup.delivered, drops: r.rollup.drops, late: r.rollup.late,
        pct: Math.round((r.rollup.delivered / r.rollup.drops) * 100),
      };
    })
    .sort((a, b) => Number(b.late > 0) - Number(a.late > 0) || a.pct - b.pct || a.plate.localeCompare(b.plate));
}

/** The Board map's height limits, and the room its panel needs around the map itself (header, zone chips, legend), in px. */
export const BOARD_MAP = { minPx: 520, maxPx: 960, chromePx: 36 } as const;

/** How tall the Board map is so its panel ends level with the column beside it; the least height when the two are stacked. PURE. */
export function boardMapHeight(sideColumnPx: number | null): number {
  if (sideColumnPx == null) return BOARD_MAP.minPx;
  return Math.min(BOARD_MAP.maxPx, Math.max(BOARD_MAP.minPx, Math.round(sideColumnPx - BOARD_MAP.chromePx)));
}

/** What a non-order stop is called on the map: its kind and its document number, e.g. "Transfer · DP-2612-031"; never the internal row key. PURE. */
export function jobTitleOf(doc: Pick<FleetDocRow, 'jobLabel' | 'codeLine'>): string | null {
  const title = [doc.jobLabel, doc.codeLine].filter(Boolean).join(' · ');
  return title || null;
}
