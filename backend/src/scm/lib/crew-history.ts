import { ASSR_LEG_BY_STOP } from './assr-board-scope';

export type CrewSeat = 'driver_1' | 'driver_2' | 'helper_1' | 'helper_2' | 'lorry';

export type CrewLogRow = {
  id: number; changed_at: string; actor_user_id: number | null;
  seat: CrewSeat; from_name: string | null; to_name: string | null;
};

export type CrewHistoryEntry = {
  id: number; at: string; by: string | null; seat: CrewSeat; from: string | null; to: string | null;
};

export type BoardRowRef =
  | { type: 'so'; docNo: string; doId: string | null }
  | { type: 'assr'; caseId: number; jobKind: 'customer_pickup' | 'inspection' | 'delivery'; seq: number }
  | { type: 'dp'; dpId: string };

/** Parse the query of GET /delivery-planning/crew-history into a board row, or null when it names none. */
export function parseBoardRowRef(q: Record<string, string | undefined>): BoardRowRef | null {
  const id = (q.id ?? '').trim();
  if (!id) return null;
  if (q.type === 'so') return { type: 'so', docNo: id, doId: /^[0-9a-f-]{36}$/i.test(q.doId ?? '') ? q.doId! : null };
  if (q.type === 'dp') return /^[0-9a-f-]{36}$/i.test(id) ? { type: 'dp', dpId: id } : null;
  if (q.type === 'assr') {
    const caseId = Number(id);
    const jobKind = q.jobKind === 'customer_pickup' || q.jobKind === 'inspection' || q.jobKind === 'delivery' ? q.jobKind : null;
    const seq = q.seq ? Number(q.seq) : 1;
    if (!Number.isInteger(caseId) || caseId <= 0 || !jobKind || !Number.isInteger(seq) || seq < 1) return null;
    return { type: 'assr', caseId, jobKind, seq };
  }
  return null;
}

export const CREW_CHECK_MAX = 200;

/** The rows of POST /delivery-planning/crew-check: each parsed like the history query
 *  (null for one that names no row), or null for a body that is not 1..CREW_CHECK_MAX rows. */
export function parseCrewCheckRows(rows: unknown): Array<BoardRowRef | null> | null {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > CREW_CHECK_MAX) return null;
  return rows.map((r) => {
    if (!r || typeof r !== 'object') return null;
    const q: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(r as Record<string, unknown>)) if (typeof v === 'string' || typeof v === 'number') q[k] = String(v);
    return parseBoardRowRef(q);
  });
}

/** The trip-stop types that carry a service-case job of this kind. */
export function stopTypesForJob(jobKind: string): string[] {
  return Object.entries(ASSR_LEG_BY_STOP).filter(([, leg]) => leg === jobKind).map(([t]) => t);
}

/** The row's driver has set off: one of its runs was started today (Malaysia date)
 *  and not cancelled. Runs never leave IN_PROGRESS on their own, so an older
 *  started run says nothing about today. */
export function onTheRoad(trips: Array<{ status: string | null; trip_date: string | null }>, todayMyt: string): boolean {
  return trips.some((t) => String(t.status ?? '').toUpperCase() === 'IN_PROGRESS' && String(t.trip_date ?? '').slice(0, 10) === todayMyt);
}

/** Newest first, with the actor's name (null = no signed-in user, e.g. a script). */
export function shapeCrewHistory(rows: CrewLogRow[], nameByUserId: Map<number, string>): CrewHistoryEntry[] {
  return [...rows]
    .sort((a, b) => b.changed_at.localeCompare(a.changed_at) || b.id - a.id)
    .map((r) => ({
      id: r.id, at: r.changed_at,
      by: r.actor_user_id == null ? null : nameByUserId.get(Number(r.actor_user_id)) ?? `User #${r.actor_user_id}`,
      seat: r.seat, from: r.from_name, to: r.to_name,
    }));
}

/** The earliest approved trip-pay month among a row's runs (scm.fn_trip_pay_settled per run), or null. */
export function firstSettled(rows: Array<{ per: string | null }>): string | null {
  const pers = rows.map((r) => r.per).filter((p): p is string => typeof p === 'string' && /^\d{4}-\d{2}$/.test(p)).sort();
  return pers[0] ?? null;
}
