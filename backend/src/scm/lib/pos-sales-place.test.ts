import { describe, expect, test } from 'vitest';
import type { FairProjectRow } from './fair-options';
import {
  NO_VENUE,
  applySalesPlace,
  readSalesPlace,
  salesPlaceFacet,
  salesPlaceSql,
  type SalesPlaceFilterable,
} from './pos-sales-place';
import { SqlParams, orBodyToSql } from './pgrest-sql';
import { NO_RENAMES } from './venue-renames';

class FakeBuilder implements SalesPlaceFilterable<FakeBuilder> {
  calls: string[] = [];
  eq(column: string, value: number) { this.calls.push(`eq ${column} ${value}`); return this; }
  is(column: string, value: null) { this.calls.push(`is ${column} ${String(value)}`); return this; }
  ilike(column: string, pattern: string) { this.calls.push(`ilike ${column} ${pattern}`); return this; }
  or(filters: string) { this.calls.push(`or ${filters}`); return this; }
}

const fair = (over: Partial<FairProjectRow> & { projectId: number }): FairProjectRow => ({
  venue: 'SUNWAY PYRAMID', organizer: 'MEGAHOME', brand: '2990', startDate: '2026-10-03',
  endDate: '2026-10-12', status: 'active', eventType: 'exhibition', ...over,
});

describe('readSalesPlace', () => {
  test('nothing picked is no filter', () => {
    expect(readSalesPlace(undefined, undefined)).toBeNull();
    expect(readSalesPlace('', '  ')).toBeNull();
  });

  test('an event id wins over a venue', () => {
    expect(readSalesPlace('41', '2990s PJ')).toEqual({ kind: 'event', projectId: 41 });
  });

  test('a venue is trimmed; the no-venue value passes through', () => {
    expect(readSalesPlace(undefined, '  2990s PJ ')).toEqual({ kind: 'venue', venue: '2990s PJ' });
    expect(readSalesPlace(undefined, NO_VENUE)).toEqual({ kind: 'venue', venue: NO_VENUE });
  });

  test('a malformed or out-of-range id never reaches the integer column', () => {
    for (const bad of ['abc', '0', '-3', '4.5', '1e3', '2147483648', '99999999999']) {
      expect(readSalesPlace(bad, undefined)).toBeNull();
    }
    expect(readSalesPlace('2147483647', undefined)).toEqual({ kind: 'event', projectId: 2147483647 });
    expect(readSalesPlace('abc', 'Mid Valley')).toEqual({ kind: 'venue', venue: 'Mid Valley' });
  });
});

describe('the tiles and the board narrow the same way', () => {
  test('an event: its linked orders', () => {
    expect(salesPlaceSql({ kind: 'event', projectId: 41 }, NO_RENAMES)).toEqual({ sql: 'project_id = ?', binds: [41] });
    const b = applySalesPlace(new FakeBuilder(), { kind: 'event', projectId: 41 }, NO_RENAMES);
    expect(b.calls).toEqual(['eq project_id 41']);
  });

  test('a venue: its orders linked to no event, case and outer spaces ignored', () => {
    expect(salesPlaceSql({ kind: 'venue', venue: '2990s PJ' }, NO_RENAMES)).toEqual({
      sql: 'project_id IS NULL AND lower(btrim(venue)) IN (lower(?))',
      binds: ['2990s PJ'],
    });
    const b = applySalesPlace(new FakeBuilder(), { kind: 'venue', venue: '2990s PJ' }, NO_RENAMES);
    expect(b.calls).toEqual(['is project_id null', 'ilike venue 2990s PJ']);
  });

  test('a venue is matched literally, never as a LIKE pattern', () => {
    const b = applySalesPlace(new FakeBuilder(), { kind: 'venue', venue: 'HALL_A 50%' }, NO_RENAMES);
    expect(b.calls).toEqual(['is project_id null', 'ilike venue HALL\\_A 50\\%']);
  });

  test('no venue recorded: unlinked orders whose venue is empty, null or spaces', () => {
    expect(salesPlaceSql({ kind: 'venue', venue: NO_VENUE }, NO_RENAMES)).toEqual({
      sql: "project_id IS NULL AND NULLIF(btrim(venue), '') IS NULL",
      binds: [],
    });
    const b = applySalesPlace(new FakeBuilder(), { kind: 'venue', venue: NO_VENUE }, NO_RENAMES);
    expect(b.calls).toEqual(['is project_id null', 'or venue.is.null,venue.match.^\\s*$']);
  });

  test('no pick leaves both untouched', () => {
    expect(salesPlaceSql(null, NO_RENAMES)).toBeNull();
    expect(applySalesPlace(new FakeBuilder(), null, NO_RENAMES).calls).toEqual([]);
  });
});

describe('salesPlaceFacet', () => {
  test('venues by name with none-recorded last, then events by start date', () => {
    const rows = [
      { projectid: 42, venuename: 'IOI CITY MALL', cnt: 1 },
      { projectid: null, venuename: '', cnt: 2 },
      { projectid: null, venuename: 'Kelana Jaya', cnt: 3 },
      { projectid: 41, venuename: 'SUNWAY PYRAMID', cnt: 2 },
      { projectid: null, venuename: '2990s PJ', cnt: 5 },
    ];
    const events = new Map([
      [41, fair({ projectId: 41 })],
      [42, fair({ projectId: 42, venue: 'IOI CITY MALL', organizer: 'ROADSHOW CO', eventType: 'solo', startDate: '2026-10-17', endDate: '2026-10-26' })],
    ]);
    expect(salesPlaceFacet(rows, events, NO_RENAMES)).toEqual([
      { kind: 'venue', venue: '2990s PJ', count: 5 },
      { kind: 'venue', venue: 'Kelana Jaya', count: 3 },
      { kind: 'venue', venue: null, count: 2 },
      {
        kind: 'event', projectId: 41, venue: 'SUNWAY PYRAMID', organizer: 'MEGAHOME', solo: false,
        brand: '2990', startDate: '2026-10-03', endDate: '2026-10-12', count: 2,
      },
      {
        kind: 'event', projectId: 42, venue: 'IOI CITY MALL', organizer: 'ROADSHOW CO', solo: true,
        brand: '2990', startDate: '2026-10-17', endDate: '2026-10-26', count: 1,
      },
    ]);
  });

  test('every order lands in exactly one entry, so the entries add up to the tile', () => {
    const rows = [
      { projectid: null, venuename: '2990s PJ', cnt: 5 },
      { projectid: 41, venuename: 'SUNWAY PYRAMID', cnt: 2 },
      { projectid: null, venuename: '', cnt: 1 },
    ];
    const total = salesPlaceFacet(rows, new Map(), NO_RENAMES).reduce((s, e) => s + e.count, 0);
    expect(total).toBe(8);
  });

  test('an event whose project could not be read keeps its orders, with no facts', () => {
    expect(salesPlaceFacet([{ projectid: '77', venuename: 'Somewhere', cnt: 4 }], new Map(), NO_RENAMES)).toEqual([
      {
        kind: 'event', projectId: 77, venue: null, organizer: null, solo: false,
        brand: null, startDate: null, endDate: null, count: 4,
      },
    ]);
  });

  test('blank facts read as null, never as an empty name', () => {
    const [entry] = salesPlaceFacet(
      [{ projectid: 41, venuename: 'x', cnt: 1 }],
      new Map([[41, fair({ projectId: 41, organizer: '  ', brand: '', endDate: null })]]),
      NO_RENAMES,
    );
    expect(entry).toMatchObject({ organizer: null, brand: null, endDate: null });
  });

  test('an empty or zero row is skipped', () => {
    expect(salesPlaceFacet([{ projectid: null, venuename: 'A', cnt: 0 }], new Map(), NO_RENAMES)).toEqual([]);
  });
});

describe('a store renamed in Project Maintenance > Venues is one place (owner 2026-12-10)', () => {
  const renames = new Map([['2990s puchong', '2990s Mini Puchong'], ['puchong showroom', '2990s Mini Puchong']]);
  const STORE = ['2990s Mini Puchong', '2990s puchong', 'puchong showroom'];

  test('the list adds its old names into one entry, named as the store is now', () => {
    const rows = [
      { projectid: null, venuename: '2990s Puchong', cnt: 4 },
      { projectid: null, venuename: '2990s mini puchong', cnt: 3 },
      { projectid: null, venuename: 'Puchong Showroom', cnt: 1 },
      { projectid: null, venuename: '2990s PJ', cnt: 5 },
    ];
    expect(salesPlaceFacet(rows, new Map(), renames)).toEqual([
      { kind: 'venue', venue: '2990s Mini Puchong', count: 8 },
      { kind: 'venue', venue: '2990s PJ', count: 5 },
    ]);
  });

  test('picking it covers its old names, on the tiles and on the board', () => {
    expect(salesPlaceSql({ kind: 'venue', venue: '2990s Mini Puchong' }, renames)).toEqual({
      sql: 'project_id IS NULL AND lower(btrim(venue)) IN (lower(?), lower(?), lower(?))',
      binds: STORE,
    });
    const b = applySalesPlace(new FakeBuilder(), { kind: 'venue', venue: '2990s Mini Puchong' }, renames);
    expect(b.calls).toEqual([
      'is project_id null',
      'or venue.ilike."2990s Mini Puchong",venue.ilike."2990s puchong",venue.ilike."puchong showroom"',
    ]);
  });

  test('an old name picked on a page opened before the rename reads as the store', () => {
    expect(salesPlaceSql({ kind: 'venue', venue: ' 2990S PUCHONG' }, renames)?.binds).toEqual(STORE);
  });

  test('inside or() each name is quoted, with its quotes, backslashes and LIKE characters escaped', () => {
    const b = applySalesPlace(
      new FakeBuilder(),
      { kind: 'venue', venue: 'Hall "A", 50%' },
      new Map([['hall_b (old)', 'Hall "A", 50%']]),
    );
    const body = 'venue.ilike."Hall \\"A\\", 50\\\\%",venue.ilike."hall\\\\_b (old)"';
    expect(b.calls).toEqual(['is project_id null', `or ${body}`]);
    const p = new SqlParams();
    expect(orBodyToSql(body, p)).toBe('(t."venue" ILIKE $1 OR t."venue" ILIKE $2)');
    expect(p.values).toEqual(['Hall "A", 50\\%', 'hall\\_b (old)']);
  });
});
