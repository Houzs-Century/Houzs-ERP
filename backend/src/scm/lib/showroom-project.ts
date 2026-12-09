// ----------------------------------------------------------------------------
// showroom-project.ts — a Showroom project (owner 2026-12-09): one ongoing
// project per showroom, no end date, shown month by month on Project Overview.
//
// ITS ORDERS are the ones linked to it (project_id) plus every order linked to
// NO project that was sold at its venue (case and outer spaces ignored), in its
// company, on or after its start date (and on or before its end date, when one
// is set). They are read that way, never re-linked: project_id keeps meaning
// "the fair it was written at" to the POS board, the Venture feed, Fair Links
// and Event Commission, and a sale written before the project existed counts
// the day the project is added.
//
// NOT A FAIR: the fair pickers and the fair link leave it out, it is no fair's
// "last event", and the field team's setup / dismantle lists skip it.
// ----------------------------------------------------------------------------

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

/** The Showroom projects among `ids`, by id. One with no start date is left
 *  out: it has no first month. Throws on a failed read. */
export async function loadShowrooms(db: D1Database, ids: readonly number[], companyId: number | null): Promise<Map<number, ShowroomProject>> {
  const out = new Map<number, ShowroomProject>();
  const unique = [...new Set(ids.filter((x) => Number.isInteger(x)))];
  if (unique.length === 0) return out;
  const res = await db.prepare(
    `SELECT p.id AS id, p.company_id AS companyid, p.venue AS venue, p.start_date AS startdate, p.end_date AS enddate
       FROM projects p
      WHERE p.id IN (${unique.map(() => '?').join(', ')}) AND ${isShowroomSql('p')}${companyId != null ? ' AND p.company_id = ?' : ''}`,
  ).bind(...unique, ...(companyId != null ? [companyId] : [])).all<Record<string, unknown>>();
  for (const r of res.results) {
    const id = Number(r.id);
    const company = Number(r.companyid);
    const startDate = ymd(r.startdate);
    if (!Number.isInteger(id) || !Number.isInteger(company) || !startDate) continue;
    out.set(id, { id, companyId: company, venue: text(r.venue), startDate, endDate: ymd(r.enddate) });
  }
  return out;
}

/** SQL over scm.mfg_sales_orders (no alias): the orders linked to no project
 *  that a showroom counts. Null for a showroom with no venue. */
export function unlinkedAtShowroomSql(s: ShowroomProject): { sql: string; binds: Array<string | number> } | null {
  if (!s.venue) return null;
  return {
    sql: `(project_id IS NULL AND company_id = ? AND lower(btrim(venue)) = lower(?) AND so_date >= ?${s.endDate ? ' AND so_date <= ?' : ''})`,
    binds: [s.companyId, s.venue, s.startDate, ...(s.endDate ? [s.endDate] : [])],
  };
}

/** Whether an order was sold at a showroom's venue: case and outer spaces
 *  ignored, as `unlinkedAtShowroomSql` compares them. */
export function atShowroomVenue(orderVenue: unknown, showroomVenue: string): boolean {
  const v = text(orderVenue);
  return v != null && v.toLowerCase() === showroomVenue.trim().toLowerCase();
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
    if (s.companyId !== company || s.venue == null || !atShowroomVenue(o.venue, s.venue)) continue;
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
