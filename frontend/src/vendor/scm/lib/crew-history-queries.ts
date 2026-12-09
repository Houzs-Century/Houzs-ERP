import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { assrSeqOf } from './delivery-job';
import type { PlanningOrder } from './delivery-planning-queries';

export type CrewSeat = 'driver_1' | 'driver_2' | 'helper_1' | 'helper_2' | 'lorry';

export type CrewHistoryEntry = {
  id: number; at: string; by: string | null; seat: CrewSeat; from: string | null; to: string | null;
};

export type CrewHistory = { entries: CrewHistoryEntry[]; onTheRoad: boolean; settledPeriod: string | null };

/** "2026-11" -> "November 2026". */
export function periodLabel(period: string): string {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y, (m || 1) - 1, 1));
  return Number.isNaN(d.getTime()) ? period : d.toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Why this row's crew is locked: its trip-pay month is approved (owner 2026-12-09). */
export function settledLockMessage(period: string): string {
  return `Payroll for ${periodLabel(period)} is approved, so this job's driver, helper and lorry can no longer change. To change it, set that month back to Draft in HR > Payroll first.`;
}

export const CREW_SEAT_LABEL: Record<CrewSeat, string> = {
  driver_1: 'Driver', driver_2: 'Driver 2', helper_1: 'Helper 1', helper_2: 'Helper 2', lorry: 'Lorry',
};

type RowKey = Pick<PlanningOrder, 'row_type' | 'so_doc_no' | 'assr_id' | 'job_kind'>;

/** The server's name for a board row (type, id, jobKind, seq), or null for a row that has no crew (a project). */
export function crewRowRef(row: RowKey): Record<string, string> | null {
  if (row.row_type === 'so') return row.so_doc_no ? { type: 'so', id: row.so_doc_no } : null;
  if (row.row_type === 'dp') { const id = row.so_doc_no.replace(/^DP:/, ''); return id ? { type: 'dp', id } : null; }
  if (row.row_type === 'assr' && row.assr_id != null && row.job_kind) {
    return { type: 'assr', id: String(row.assr_id), jobKind: row.job_kind, seq: String(assrSeqOf(row.so_doc_no)) };
  }
  return null;
}

/** The crew-history query string of a board row, or null for a row that has no crew (a project). */
export function crewHistoryPath(row: RowKey): string | null {
  const ref = crewRowRef(row);
  return ref ? `/delivery-planning/crew-history?${new URLSearchParams(ref).toString()}` : null;
}

/** The row is on a run (a live trip the board shows: trip id, or the run number echoed onto a service-case leg).
 *  A row on no run cannot have set off or be in a paid month, so the board does not ask the server. */
export function rowHasRun(row: Pick<PlanningOrder, 'trip_id' | 'trip_no'>): boolean {
  return !!(row.trip_id || row.trip_no);
}

type CrewState = { onTheRoad: boolean; settledPeriod: string | null };

async function fetchCrewStates(rows: RowKey[]): Promise<Array<CrewState | null>> {
  const refs = rows.map(crewRowRef);
  const asked = refs.flatMap((r, i) => (r ? [{ r, i }] : []));
  const out: Array<CrewState | null> = rows.map(() => null);
  for (let k = 0; k < asked.length; k += 200) {
    const part = asked.slice(k, k + 200);
    const res = await authedFetch<{ results: Array<CrewState | null> }>('/delivery-planning/crew-check', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: part.map((p) => p.r) }),
    });
    part.forEach((p, j) => { out[p.i] = res.results[j] ?? null; });
  }
  return out;
}

export function fetchCrewHistory(path: string): Promise<CrewHistory> {
  return authedFetch<CrewHistory>(path);
}

export function useCrewHistory(row: PlanningOrder | null) {
  const path = row ? crewHistoryPath(row) : null;
  return useQuery({
    queryKey: ['delivery-planning', 'crew-history', path],
    enabled: !!path,
    queryFn: () => fetchCrewHistory(path!),
    staleTime: 0,
  });
}

/** Before changing a row's crew: refuse when its trip-pay month is approved, and
 *  ask when its driver has already set off today. True = go ahead. A failed check
 *  never blocks the change (the database still refuses a settled month). */
export async function confirmCrewChangeOnRoad(
  row: Pick<PlanningOrder, 'row_type' | 'so_doc_no' | 'assr_id' | 'job_kind' | 'ref' | 'trip_id' | 'trip_no'>,
  ask: (o: { title: string; body: string; confirmLabel: string; danger: boolean }) => Promise<boolean>,
  tell: (o: { title: string; body: string; tone: 'error' }) => unknown,
): Promise<boolean> {
  if (!rowHasRun(row) || !crewRowRef(row)) return true;
  let state: CrewState | null;
  try { [state] = await fetchCrewStates([row]); } catch { return true; }
  if (!state) return true;
  if (state.settledPeriod) {
    void tell({ title: 'Crew is locked', body: `${row.ref ?? row.so_doc_no}: ${settledLockMessage(state.settledPeriod)}`, tone: 'error' });
    return false;
  }
  if (!state.onTheRoad) return true;
  return ask({
    title: 'The driver has already set off',
    body: `${row.ref ?? row.so_doc_no}: this job's run was started today. The driver's phone shows the job on the current run; after the change it moves to the new crew. Change it anyway?`,
    confirmLabel: 'Change anyway',
    danger: true,
  });
}

/** Split rows for a bulk crew paste: those whose trip-pay month is approved (skipped)
 *  and those whose driver has already set off today. A failed check counts as neither. */
export async function crewPasteChecks<T extends RowKey & Pick<PlanningOrder, 'trip_id' | 'trip_no'>>(rows: T[]): Promise<{ settled: T[]; onRoad: T[] }> {
  const onRun = rows.filter(rowHasRun);
  if (!onRun.length) return { settled: [], onRoad: [] };
  let states: Array<CrewState | null>;
  try { states = await fetchCrewStates(onRun); } catch { return { settled: [], onRoad: [] }; }
  return {
    settled: onRun.filter((_, i) => !!states[i]?.settledPeriod),
    onRoad: onRun.filter((_, i) => !states[i]?.settledPeriod && !!states[i]?.onTheRoad),
  };
}
