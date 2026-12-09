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

/** The crew-history query string of a board row, or null for a row that has no crew (a project). */
export function crewHistoryPath(row: Pick<PlanningOrder, 'row_type' | 'so_doc_no' | 'assr_id' | 'job_kind'>): string | null {
  const q = new URLSearchParams();
  if (row.row_type === 'so') { q.set('type', 'so'); q.set('id', row.so_doc_no); }
  else if (row.row_type === 'dp') { q.set('type', 'dp'); q.set('id', String(row.so_doc_no ?? '').replace(/^DP:/, '')); }
  else if (row.row_type === 'assr' && row.assr_id != null && row.job_kind) {
    q.set('type', 'assr'); q.set('id', String(row.assr_id)); q.set('jobKind', row.job_kind);
    q.set('seq', String(assrSeqOf(row.so_doc_no)));
  } else return null;
  if (!q.get('id')) return null;
  return `/delivery-planning/crew-history?${q.toString()}`;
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
  row: Pick<PlanningOrder, 'row_type' | 'so_doc_no' | 'assr_id' | 'job_kind' | 'ref'>,
  ask: (o: { title: string; body: string; confirmLabel: string; danger: boolean }) => Promise<boolean>,
  tell: (o: { title: string; body: string; tone: 'error' }) => unknown,
): Promise<boolean> {
  const path = crewHistoryPath(row);
  if (!path) return true;
  let state: CrewHistory;
  try { state = await fetchCrewHistory(path); } catch { return true; }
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
export async function crewPasteChecks<T extends Pick<PlanningOrder, 'row_type' | 'so_doc_no' | 'assr_id' | 'job_kind'>>(rows: T[]): Promise<{ settled: T[]; onRoad: T[] }> {
  const states = await Promise.all(rows.map(async (r) => {
    const path = crewHistoryPath(r);
    if (!path) return null;
    try { return await fetchCrewHistory(path); } catch { return null; }
  }));
  return {
    settled: rows.filter((_, i) => !!states[i]?.settledPeriod),
    onRoad: rows.filter((_, i) => !states[i]?.settledPeriod && !!states[i]?.onTheRoad),
  };
}
