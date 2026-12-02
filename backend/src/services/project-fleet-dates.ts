// A confirmed PMS project only reaches the Delivery Planning board once it has a
// setup / dismantle date (that is the fleet commitment the board mirrors). Owner
// 2026-10-31: on confirm, derive those from the event window so the project shows
// without re-keying the dates — setup = event start - 1 day, dismantle = event
// end + 1 day (the dominant convention in the existing data: ~253 projects at -1
// and ~203 at +1). Pure + confirmed-only, so it mirrors exactly what the board
// shows and never fights a hand-set date.
//
// Owner 2026-12-02: the dates also have to STAY right when the event is
// rescheduled. The confirm-time fill is fill-only, so amending start_date /
// end_date used to leave setup / dismantle frozen at the ORIGINAL window —
// prod projects 202/203/204 (Setia Spice, moved to 2026-12-11→13) still carried
// setup 2026-12-03, one day before their original 2026-12-04 date, and so showed
// on the wrong Delivery Planning day. We now also MOVE a stored date on
// reschedule, but only when it is still exactly the value we would have derived
// from the OLD window (so it was auto-derived, never keyed) — a date the operator
// set off-convention is left untouched. The caller passes the previous window
// (prev_start_date / prev_end_date) so we can tell the two apart.
import type { Env } from "../types";

/** Shift a YYYY-MM-DD (or YYYY-MM-DDThh:mm) date string by `days`, returning
 *  YYYY-MM-DD, or null when the input is empty / unparseable. UTC math so a plain
 *  calendar date never drifts a day across a timezone. */
export function shiftYmd(value: string | null | undefined, days: number): string | null {
  if (!value) return null;
  const ymd = String(value).slice(0, 10);
  const t = Date.parse(`${ymd}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  return new Date(t + days * 86400000).toISOString().slice(0, 10);
}

export type ProjectFleetDateInput = {
  status: string | null;
  archived_at: string | null;
  start_date: string | null;
  end_date: string | null;
  setup_start_at: string | null;
  dismantle_start_at: string | null;
  /** The event window BEFORE this patch, supplied by patchProject when
   *  start_date / end_date are being amended. Lets a reschedule tell an
   *  auto-derived setup / dismantle date (which should move) from a hand-set one
   *  (which must not). Omitted on create / confirm, where there is no previous
   *  window and the fill-only path applies. */
  prev_start_date?: string | null;
  prev_end_date?: string | null;
};

/** True when `stored` is exactly the date this module would have derived from the
 *  PREVIOUS event date (`prev` shifted by `days`) — i.e. it is the auto-derived
 *  value, not one an operator keyed off-convention. Compared date-only so a stored
 *  value that carries a time component still matches the date-only derived form.
 *  False when there is no previous date to compare against (create / confirm). */
function isAutoDerived(stored: string, prev: string | null | undefined, days: number): boolean {
  const prevAuto = shiftYmd(prev, days);
  return prevAuto !== null && String(stored).slice(0, 10) === prevAuto;
}

/** The setup / dismantle dates a project should be given from its event window,
 *  or an empty object when nothing needs to change. Only a CONFIRMED, non-archived
 *  project qualifies (a pending or cancelled one gets nothing, matching the board).
 *
 *  Each date is handled independently against its own source (setup ← start - 1,
 *  dismantle ← end + 1):
 *   - EMPTY  → filled from the event window (the confirm-time behaviour).
 *   - SET, and the event date changed, and the stored value is still the one we
 *     would have derived from the OLD date → MOVED to track the new date (a
 *     reschedule of an auto-derived date).
 *   - SET to anything else → left untouched (a value the operator keyed by hand,
 *     including a per-lorry date that wrote through to setup_start_at). */
export function deriveProjectFleetDates(p: ProjectFleetDateInput): {
  setup_start_at?: string;
  dismantle_start_at?: string;
} {
  const out: { setup_start_at?: string; dismantle_start_at?: string } = {};
  if (p.status !== 'confirmed' || p.archived_at) return out;

  // SETUP = event start - 1 day.
  const setupWant = shiftYmd(p.start_date, -1);
  if (!p.setup_start_at) {
    if (setupWant) out.setup_start_at = setupWant;
  } else if (
    setupWant &&
    p.prev_start_date != null &&
    p.prev_start_date !== p.start_date &&
    isAutoDerived(p.setup_start_at, p.prev_start_date, -1)
  ) {
    out.setup_start_at = setupWant;
  }

  // DISMANTLE = event end + 1 day (mirror of setup).
  const dismantleWant = shiftYmd(p.end_date, 1);
  if (!p.dismantle_start_at) {
    if (dismantleWant) out.dismantle_start_at = dismantleWant;
  } else if (
    dismantleWant &&
    p.prev_end_date != null &&
    p.prev_end_date !== p.end_date &&
    isAutoDerived(p.dismantle_start_at, p.prev_end_date, 1)
  ) {
    out.dismantle_start_at = dismantleWant;
  }

  return out;
}

/** Read a project back and reconcile its setup / dismantle dates against the event
 *  window (see deriveProjectFleetDates): fill them on confirm, and move a still
 *  auto-derived one when the event is rescheduled. A no-op when there is nothing
 *  to change. Called from patchProject after the main write, only when the patch
 *  touched status / start_date / end_date; `prev` carries the pre-patch window so
 *  a reschedule can be told from a fresh confirm. */
export async function applyProjectFleetDates(
  env: Env,
  id: number,
  prev?: { start_date: string | null; end_date: string | null },
): Promise<void> {
  const cur = await env.DB.prepare(
    `SELECT status, archived_at, start_date, end_date, setup_start_at, dismantle_start_at
       FROM projects WHERE id = ?`
  )
    .bind(id)
    .first<ProjectFleetDateInput>();
  const fill = cur
    ? deriveProjectFleetDates({
        ...cur,
        prev_start_date: prev?.start_date ?? null,
        prev_end_date: prev?.end_date ?? null,
      })
    : {};
  const cols = Object.keys(fill) as Array<keyof typeof fill>;
  if (!cols.length) return;
  await env.DB.prepare(
    `UPDATE projects SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`
  )
    .bind(...cols.map((k) => fill[k]), id)
    .run();
}
