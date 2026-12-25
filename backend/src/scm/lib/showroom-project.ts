// ----------------------------------------------------------------------------
// showroom-project.ts — a Showroom project (owner 2026-12-09): one ongoing
// project per showroom, no end date, shown month by month on Project Overview.
//
// ITS ORDERS are the ones linked to it (project_id) plus every order linked to
// NO project that was sold at its venue (case and outer spaces ignored), in its
// company, on or after its start date (and on or before its end date, when one
// is set). "Its venue" is also every name its store had before a rename in
// Project Maintenance > Venues (owner 2026-12-10: the rename carries the
// project with it, venue-rename.ts, and orders keep the name they were sold
// under; which former names count is venue-renames.ts). They are read that
// way, never re-linked: project_id keeps meaning
// "the fair it was written at" to the POS board, the Venture feed, Fair Links
// and Event Commission, and a sale written before the project existed counts
// the day the project is added.
//
// NOT A FAIR: the fair pickers and the fair link leave it out, it is no fair's
// "last event", and the field team's setup / dismantle lists skip it.
// ----------------------------------------------------------------------------

import { NO_RENAMES, loadVenueRenames, venueKey, venueNamesOf } from './venue-renames';

export const SHOWROOM_SLUG = 'showroom';

/** SQL: the project aliased `alias` is a Showroom. */
export function isShowroomSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM project_event_types st WHERE st.id = ${alias}.event_type_id AND st.slug = '${SHOWROOM_SLUG}')`;
}

/** SQL: the project aliased `alias` is not a Showroom (one with no type is not). */
export function notShowroomSql(alias: string): string {
  return `NOT ${isShowroomSql(alias)}`;
}

export type ShowroomProject = {
  id: number;
  companyId: number;
  venue: string | null;
  /** Names its orders match: the venue, then its store's former names (owner 2026-12-10). */
  venueNames: string[];
  startDate: string;
  endDate: string | null;
};

const ymd = (v: unknown): string | null => {
  const s = v == null ? '' : String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const text = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s === '' ? null : s;
};

async function readShowrooms(db: D1Database, where: string, binds: readonly number[]): Promise<Array<ShowroomProject & { live: boolean }>> {
  const res = await db.prepare(
    `SELECT p.id AS id, p.company_id AS companyid, p.venue AS venue, p.start_date AS startdate, p.end_date AS enddate,
            CASE WHEN p.archived_at IS NULL AND lower(coalesce(p.status, '')) <> 'cancelled' THEN 1 ELSE 0 END AS live
       FROM projects p
      WHERE ${where} AND ${isShowroomSql('p')}`,
  ).bind(...binds).all<Record<string, unknown>>();
  const showrooms: Array<ShowroomProject & { live: boolean }> = [];
  for (const r of res.results) {
    const id = Number(r.id);
    const company = Number(r.companyid);
    const startDate = ymd(r.startdate);
    if (!Number.isInteger(id) || !Number.isInteger(company) || !startDate) continue;
    const venue = text(r.venue);
    showrooms.push({ id, companyId: company, venue, venueNames: venue ? [venue] : [], startDate, endDate: ymd(r.enddate), live: Number(r.live) === 1 });
  }
  const renames = await loadVenueRenames(db, showrooms.filter((s) => s.venue != null).map((s) => s.companyId));
  for (const s of showrooms) {
    for (const name of s.venue ? venueNamesOf(s.venue, renames.get(s.companyId) ?? NO_RENAMES) : []) {
      if (!s.venueNames.some((n) => venueKey(n) === venueKey(name))) s.venueNames.push(name);
    }
  }
  return showrooms;
}

/** The Showroom projects among `ids`, by id. One with no start date is left
 *  out: it has no first month. Throws on a failed read. */
export async function loadShowrooms(db: D1Database, ids: readonly number[], companyId: number | null): Promise<Map<number, ShowroomProject>> {
  const unique = [...new Set(ids.filter((x) => Number.isInteger(x)))];
  if (unique.length === 0) return new Map();
  const found = await readShowrooms(
    db, `p.id IN (${unique.map(() => '?').join(', ')})${companyId != null ? ' AND p.company_id = ?' : ''}`, [...unique, ...(companyId != null ? [companyId] : [])],
  );
  return new Map(found.map(({ live: _live, ...s }) => [s.id, s] as const));
}

/** Every Showroom project of a company, the first opened first (owner 2026-12-16:
 *  its P&L by showroom). `live`: neither archived nor cancelled. Throws on a failed read. */
export async function loadCompanyShowrooms(db: D1Database, companyId: number): Promise<Array<ShowroomProject & { live: boolean }>> {
  const found = await readShowrooms(db, 'p.company_id = ?', [companyId]);
  return found.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id - b.id);
}

/** SQL over scm.mfg_sales_orders (no alias): the orders linked to no project
 *  that a showroom counts. Null for a showroom with no venue. */
export function unlinkedAtShowroomSql(s: ShowroomProject): { sql: string; binds: Array<string | number> } | null {
  if (s.venueNames.length === 0) return null;
  return {
    sql: `(project_id IS NULL AND company_id = ? AND lower(btrim(venue)) IN (${s.venueNames.map(() => 'lower(?)').join(', ')}) AND so_date >= ?${s.endDate ? ' AND so_date <= ?' : ''})`,
    binds: [s.companyId, ...s.venueNames, s.startDate, ...(s.endDate ? [s.endDate] : [])],
  };
}

/** Whether an order was sold under one of a showroom's names: case and outer
 *  spaces ignored, as `unlinkedAtShowroomSql` compares them. */
export function atShowroomVenue(orderVenue: unknown, venueNames: readonly string[]): boolean {
  const v = text(orderVenue);
  return v != null && venueNames.some((n) => venueKey(n) === v.toLowerCase());
}

/** The project an order counts under: its own link, else the showroom at its
 *  venue whose period holds its date (the later-started one, should two). */
export function projectOfOrder(
  o: { project_id: unknown; venue: unknown; so_date: unknown; company_id: unknown },
  showrooms: readonly ShowroomProject[],
): number | null {
  if (o.project_id != null && o.project_id !== '') {
    const id = Number(o.project_id);
    return Number.isInteger(id) ? id : null;
  }
  const day = ymd(o.so_date);
  const company = Number(o.company_id);
  if (text(o.venue) == null || !day) return null;
  let best: ShowroomProject | null = null;
  for (const s of showrooms) {
    if (s.companyId !== company || !atShowroomVenue(o.venue, s.venueNames)) continue;
    if (day < s.startDate || (s.endDate != null && day > s.endDate)) continue;
    if (!best || s.startDate > best.startDate || (s.startDate === best.startDate && s.id < best.id)) best = s;
  }
  return best ? best.id : null;
}

/** Every month ('YYYY-MM') a showroom runs in, up to its end or today,
 *  whichever comes first. None when it has not opened yet. */
export function monthsOfShowroom(s: Pick<ShowroomProject, 'startDate' | 'endDate'>, today: string): string[] {
  const last = (s.endDate != null && s.endDate < today ? s.endDate : today).slice(0, 7);
  const out: string[] = [];
  let y = Number(s.startDate.slice(0, 4));
  let m = Number(s.startDate.slice(5, 7));
  for (let key = s.startDate.slice(0, 7); key <= last; ) {
    out.push(key);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    key = `${y}-${String(m).padStart(2, '0')}`;
  }
  return out;
}

/** A month row's first and last day: the whole month, except the showroom's
 *  own first and last day in the months it opens and closes. */
export function monthSpan(s: Pick<ShowroomProject, 'startDate' | 'endDate'>, month: string): { startDate: string; endDate: string } {
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return {
    startDate: s.startDate.slice(0, 7) === month ? s.startDate : `${month}-01`,
    endDate: s.endDate != null && s.endDate.slice(0, 7) === month ? s.endDate : `${month}-${String(days).padStart(2, '0')}`,
  };
}
