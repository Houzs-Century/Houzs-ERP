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
// under), unless another active store of the same company carries that name
// now: then the orders under it are that store's. They are read that way, never re-linked: project_id keeps meaning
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
const nameKey = (name: string): string => name.trim().toLowerCase();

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
  const showrooms: ShowroomProject[] = [];
  for (const r of res.results) {
    const id = Number(r.id);
    const company = Number(r.companyid);
    const startDate = ymd(r.startdate);
    if (!Number.isInteger(id) || !Number.isInteger(company) || !startDate) continue;
    const venue = text(r.venue);
    showrooms.push({ id, companyId: company, venue, venueNames: venue ? [venue] : [], startDate, endDate: ymd(r.enddate) });
  }
  const former = await formerNamesOf(db, showrooms);
  for (const s of showrooms) {
    for (const name of s.venue ? former.get(`${s.companyId}|${nameKey(s.venue)}`) ?? [] : []) {
      if (!s.venueNames.some((n) => nameKey(n) === nameKey(name))) s.venueNames.push(name);
    }
    out.set(s.id, s);
  }
  return out;
}

async function formerNamesOf(db: D1Database, showrooms: readonly ShowroomProject[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const withVenue = showrooms.filter((s): s is ShowroomProject & { venue: string } => s.venue != null);
  if (withVenue.length === 0) return out;
  const companies = [...new Set(withVenue.map((s) => s.companyId))];
  const keys = [...new Set(withVenue.map((s) => nameKey(s.venue)))];
  const res = await db.prepare(
    `SELECT v.company_id AS companyid, v.name AS venue, f.name AS former
       FROM project_venues v
       JOIN project_venue_former_names f ON f.venue_id = v.id AND f.company_id = v.company_id
      WHERE v.company_id IN (${companies.map(() => '?').join(', ')})
        AND lower(trim(v.name)) IN (${keys.map(() => '?').join(', ')})
        AND NOT EXISTS (SELECT 1 FROM project_venues o
                         WHERE o.company_id = v.company_id AND o.active = 1 AND o.id <> v.id
                           AND lower(trim(o.name)) = lower(trim(f.name)))
      ORDER BY f.renamed_at DESC, f.id DESC`,
  ).bind(...companies, ...keys).all<Record<string, unknown>>();
  for (const r of res.results) {
    const company = Number(r.companyid);
    const venue = text(r.venue);
    const name = text(r.former);
    if (!Number.isInteger(company) || !venue || !name) continue;
    const k = `${company}|${nameKey(venue)}`;
    out.set(k, [...(out.get(k) ?? []), name]);
  }
  return out;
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
  return v != null && venueNames.some((n) => nameKey(n) === v.toLowerCase());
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
