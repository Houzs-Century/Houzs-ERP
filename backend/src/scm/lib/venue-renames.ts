// ----------------------------------------------------------------------------
// venue-renames — a store's former names, read as its name now.
//
// Owner 2026-12-10: renaming a store in Project Maintenance > Venues keeps the
// orders sold under the old name counting for it (「要自动改」), and the 2990 POS
// My-orders place list shows the old and the new name as one entry
// (「要合成哦，不应该分开」). Orders keep the text they were sold under
// (venue-rename.ts), so the names are folded when read.
//
// A former name that another active store of the same company carries now is
// that store's, so it is left out. A name two stores both had once folds to
// the one renamed last.
// ----------------------------------------------------------------------------

/** Lower-cased, trimmed former name -> the store's name now. */
export type VenueRenames = ReadonlyMap<string, string>;

export const NO_RENAMES: VenueRenames = new Map();

export const venueKey = (name: string): string => name.trim().toLowerCase();

/** Each company's renames. Throws on a failed read. */
export async function loadVenueRenames(db: D1Database, companyIds: readonly number[]): Promise<Map<number, VenueRenames>> {
  const out = new Map<number, Map<string, string>>();
  const ids = [...new Set(companyIds.filter((x) => Number.isInteger(x)))];
  if (ids.length === 0) return out;
  const res = await db.prepare(
    `SELECT f.company_id AS companyid, f.name AS former, v.name AS current
       FROM project_venue_former_names f
       JOIN project_venues v ON v.id = f.venue_id AND v.company_id = f.company_id
      WHERE f.company_id IN (${ids.map(() => '?').join(', ')})
        AND NOT EXISTS (SELECT 1 FROM project_venues o
                         WHERE o.company_id = f.company_id AND o.active = 1 AND o.id <> v.id
                           AND lower(trim(o.name)) = lower(trim(f.name)))
      ORDER BY f.renamed_at DESC, f.id DESC`,
  ).bind(...ids).all<Record<string, unknown>>();
  for (const r of res.results) {
    const companyId = Number(r.companyid);
    const former = typeof r.former === 'string' ? venueKey(r.former) : '';
    const current = typeof r.current === 'string' ? r.current.trim() : '';
    if (!Number.isInteger(companyId) || former === '' || current === '' || former === venueKey(current)) continue;
    const renames = out.get(companyId) ?? new Map<string, string>();
    if (!renames.has(former)) renames.set(former, current);
    out.set(companyId, renames);
  }
  return out;
}

/** One company's renames; none when the company is not known. Throws on a failed read. */
export async function loadCompanyVenueRenames(db: D1Database, companyId: number | null): Promise<VenueRenames> {
  if (companyId === null) return NO_RENAMES;
  return (await loadVenueRenames(db, [companyId])).get(companyId) ?? NO_RENAMES;
}

/** The name a venue text is read as: its store's name now when it is a former name. */
export function currentVenueName(venue: string, renames: VenueRenames): string {
  return renames.get(venueKey(venue)) ?? venue.trim();
}

/** Every venue text read as `venue`: its name now, then its store's former names. */
export function venueNamesOf(venue: string, renames: VenueRenames): [string, ...string[]] {
  const now = currentVenueName(venue, renames);
  const names: [string, ...string[]] = [now];
  for (const [former, current] of renames) {
    if (venueKey(current) === venueKey(now)) names.push(former);
  }
  return names;
}
