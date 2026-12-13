import { describe, expect, it } from 'vitest';
import { changedRows, followerStatements, storeRename, type StoreRename } from './venue-rename';
import { isShowroomSql } from './showroom-project';

/* A store renamed in Project Maintenance > Venues takes its Showroom projects
 * and showroom warehouses with it, in its own company, and keeps its old name
 * for the orders written under it (owner 2026-12-10). Orders and fairs are
 * never touched. */

const STORE = { companyId: 2, venueId: 111, name: 'Showroom Old' };

describe('storeRename — what a name change carries', () => {
  it('a new name: the followers move and the old name is kept', () => {
    expect(storeRename(STORE, '  Showroom New ', 7)).toEqual({
      companyId: 2, venueId: 111, oldName: 'Showroom Old', newName: 'Showroom New', renamedBy: 7, rememberOldName: true,
    });
  });

  it('the same name, or one the database folds back to it, carries nothing', () => {
    expect(storeRename(STORE, 'Showroom Old', 7)).toBeNull();
    expect(storeRename(STORE, ' Showroom Old  ', 7)).toBeNull();
    expect(storeRename({ ...STORE, name: '2990s PJ' }, 'pj showroom', 7)).toBeNull();
    expect(storeRename(STORE, '   ', 7)).toBeNull();
  });

  it('only the case changed: the followers take the new spelling, no former name is kept', () => {
    expect(storeRename(STORE, 'SHOWROOM OLD', null)).toMatchObject({ newName: 'SHOWROOM OLD', rememberOldName: false, renamedBy: null });
  });
});

describe('followerStatements — the follow-ups, in the store company only', () => {
  const capture = () => {
    const stmts: Array<{ sql: string; binds: unknown[] }> = [];
    const db = {
      prepare: (sql: string) => ({
        bind: (...binds: unknown[]) => {
          const s = { sql, binds };
          stmts.push(s);
          return s;
        },
      }),
    } as unknown as D1Database;
    return { db, stmts };
  };
  const RENAME = storeRename(STORE, 'Showroom New', 7) as StoreRename;

  it('Showroom projects at the old name take the new one; a fair keeps its venue', () => {
    const { db, stmts } = capture();
    followerStatements(db, RENAME);
    const projects = stmts[0]!;
    expect(projects.sql).toMatch(/^UPDATE projects SET venue = \?/);
    expect(projects.sql).toContain('company_id = ?');
    expect(projects.sql).toContain('lower(trim(venue)) = lower(trim(?))');
    expect(projects.sql).toContain(isShowroomSql('projects'));
    expect(projects.binds).toEqual(['Showroom New', 2, 'Showroom Old']);
  });

  it('showroom warehouses at the old Venue name take the new one; their own name and stock are not touched', () => {
    const { db, stmts } = capture();
    followerStatements(db, RENAME);
    const warehouses = stmts[1]!;
    expect(warehouses.sql).toMatch(/^UPDATE scm\.warehouses SET venue_name = \?, updated_at = now\(\)\s+WHERE/);
    expect(warehouses.sql).toContain('company_id = ?');
    expect(warehouses.sql).toContain('is_showroom = true');
    expect(warehouses.sql).toContain('lower(btrim(venue_name)) = lower(btrim(?))');
    expect(warehouses.sql).not.toMatch(/\bSET\b[^]*\bname = /);
    expect(warehouses.binds).toEqual(['Showroom New', 2, 'Showroom Old']);
  });

  it('the old name is recorded for the store; no order is written', () => {
    const { db, stmts } = capture();
    followerStatements(db, RENAME);
    expect(stmts).toHaveLength(3);
    expect(stmts[2]!.sql).toContain('INSERT INTO project_venue_former_names (company_id, venue_id, name, renamed_by)');
    expect(stmts[2]!.binds).toEqual([2, 111, 'Showroom Old', 7]);
    expect(stmts.some((s) => /mfg_sales_orders/.test(s.sql))).toBe(false);
  });

  it('a case-only rename records no former name', () => {
    const { db, stmts } = capture();
    followerStatements(db, storeRename(STORE, 'showroom old', 7) as StoreRename);
    expect(stmts).toHaveLength(2);
  });
});

describe('changedRows — rows one batch statement changed', () => {
  it('reads D1 and the Postgres adapter alike', () => {
    expect(changedRows({ meta: { changes: 2 } })).toBe(2);
    expect(changedRows(Object.assign([], { count: 1 }))).toBe(1);
    expect(changedRows(undefined)).toBe(0);
    expect(changedRows({ meta: {} })).toBe(0);
  });
});
