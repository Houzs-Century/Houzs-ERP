// ----------------------------------------------------------------------------
// venue-rename.ts — a store renamed in Projects > Project Maintenance > Venues
// takes its Showroom projects and showroom warehouses with it (owner
// 2026-12-10: 「门店名单和门店项目的地点名字是连接的」, then 「要自动改」).
//
// WHAT FOLLOWS, in the store's own company only, in the same transaction as the
// rename (a D1 batch; the Postgres adapter runs one as a transaction):
//   - every Showroom project whose venue is the old name (case and outer spaces
//     ignored) takes the new name;
//   - every showroom warehouse whose Venue name is the old name takes the new
//     one. The warehouse's own name and its stock are not touched (stock is kept
//     by warehouse id, display items included);
//   - the old name is recorded (project_venue_former_names), so a Showroom
//     project still counts the orders written under it (showroom-project.ts).
//     A rename that changes only case or outer spaces records none: the order
//     match ignores both. The new name is taken as the database will store it
//     (known aliases folded, canonical-venue.ts).
//
// WHAT DOES NOT: orders, and fairs. An order keeps the venue it was sold under,
// and a changed order venue would re-send it to the Venture Portal
// (trg_vp_outbox_so). A fair took place where it took place.
//
// Nothing here reaches the Venture Portal: the Sales Attending push leaves
// Showroom projects out (vp_build_attendance), and trg_vp_outbox_project only
// re-queues orders linked to the project, which the fair link never does for a
// Showroom.
// ----------------------------------------------------------------------------

import { canonicalizeVenue } from './canonical-venue';
import { isShowroomSql } from './showroom-project';

export type StoreRename = {
  companyId: number;
  venueId: number;
  oldName: string;
  newName: string;
  renamedBy: number | null;
  rememberOldName: boolean;
};

const matchKey = (name: string): string => name.trim().toLowerCase();

/** The rename a store's name change carries, or null when the stored name does
 *  not change. PURE. */
export function storeRename(
  store: { companyId: number; venueId: number; name: string },
  nextName: string,
  renamedBy: number | null,
): StoreRename | null {
  const oldName = store.name.trim();
  const newName = canonicalizeVenue(nextName) ?? nextName.trim();
  if (newName === '' || newName === oldName) return null;
  return {
    companyId: store.companyId,
    venueId: store.venueId,
    oldName,
    newName,
    renamedBy,
    rememberOldName: matchKey(newName) !== matchKey(oldName),
  };
}

/** The statements that carry a rename, to run in one batch after the store's
 *  own UPDATE: Showroom projects, then showroom warehouses, then the former
 *  name. Raw SQL rather than Drizzle because they must share that batch. */
export function followerStatements(db: D1Database, r: StoreRename): D1PreparedStatement[] {
  const out = [
    db.prepare(
      `UPDATE projects SET venue = ?, updated_at = datetime('now')
        WHERE company_id = ? AND lower(trim(venue)) = lower(trim(?)) AND ${isShowroomSql('projects')}`,
    ).bind(r.newName, r.companyId, r.oldName),
    db.prepare(
      `UPDATE scm.warehouses SET venue_name = ?, updated_at = now()
        WHERE company_id = ? AND is_showroom = true AND lower(btrim(venue_name)) = lower(btrim(?))`,
    ).bind(r.newName, r.companyId, r.oldName),
  ];
  if (r.rememberOldName) {
    out.push(
      db.prepare(
        `INSERT INTO project_venue_former_names (company_id, venue_id, name, renamed_by) VALUES (?, ?, ?, ?)`,
      ).bind(r.companyId, r.venueId, r.oldName, r.renamedBy),
    );
  }
  return out;
}

/** Rows one batch statement changed: D1 reports `meta.changes`, the Postgres
 *  adapter a row list carrying `count`. */
export function changedRows(result: unknown): number {
  const r = result as { meta?: { changes?: unknown }; count?: unknown } | null | undefined;
  const n = Number(r?.meta?.changes ?? r?.count ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
