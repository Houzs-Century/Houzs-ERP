import { describe, expect, it } from 'vitest';
import {
  NO_RENAMES,
  currentVenueName,
  loadCompanyVenueRenames,
  loadVenueRenames,
  venueNamesOf,
} from './venue-renames';

const fakeDb = (rows: Array<Record<string, unknown>>) => {
  const calls: Array<{ sql: string; binds: unknown[] }> = [];
  const db = {
    prepare: (sql: string) => ({
      bind: (...binds: unknown[]) => ({
        all: async () => {
          calls.push({ sql, binds });
          return { results: rows };
        },
      }),
    }),
  } as unknown as D1Database;
  return { db, calls };
};

describe('loadVenueRenames', () => {
  it('reads each company once, joined to the store in the same company', async () => {
    const { db, calls } = fakeDb([]);
    await loadVenueRenames(db, [2, 1, 2]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.binds).toEqual([2, 1]);
    expect(calls[0]!.sql).toContain('JOIN project_venues v ON v.id = f.venue_id AND v.company_id = f.company_id');
    expect(calls[0]!.sql).toContain('WHERE f.company_id IN (?, ?)');
  });

  it('leaves out a former name another active store of the same company carries now', async () => {
    const { db, calls } = fakeDb([]);
    await loadVenueRenames(db, [2]);
    expect(calls[0]!.sql).toMatch(
      /NOT EXISTS \(SELECT 1 FROM project_venues o\s+WHERE o\.company_id = f\.company_id AND o\.active = 1 AND o\.id <> v\.id\s+AND lower\(trim\(o\.name\)\) = lower\(trim\(f\.name\)\)\)/,
    );
    expect(calls[0]!.sql).toContain('ORDER BY f.renamed_at DESC, f.id DESC');
  });

  it('maps each former name to the store name now, per company; the latest rename wins a shared name', async () => {
    const { db } = fakeDb([
      { companyid: 2, former: ' Old Name ', current: ' Showroom One ' },
      { companyid: '2', former: 'OLD NAME', current: 'Showroom Two' },
      { companyid: 2, former: 'showroom one', current: 'Showroom One' },
      { companyid: 2, former: '', current: 'Showroom One' },
      { companyid: 2, former: 'Older', current: '' },
      { companyid: 1, former: 'Old Name', current: 'Hall A' },
    ]);
    const got = await loadVenueRenames(db, [2, 1]);
    expect([...(got.get(2) ?? [])]).toEqual([['old name', 'Showroom One']]);
    expect([...(got.get(1) ?? [])]).toEqual([['old name', 'Hall A']]);
  });

  it('reads nothing for no company', async () => {
    const { db, calls } = fakeDb([]);
    expect((await loadVenueRenames(db, [])).size).toBe(0);
    expect(await loadCompanyVenueRenames(db, null)).toBe(NO_RENAMES);
    expect(calls).toHaveLength(0);
  });

  it('one company: its renames, or none', async () => {
    const { db } = fakeDb([{ companyid: 2, former: 'Old Name', current: 'Showroom One' }]);
    expect([...(await loadCompanyVenueRenames(db, 2))]).toEqual([['old name', 'Showroom One']]);
    expect(await loadCompanyVenueRenames(fakeDb([]).db, 2)).toBe(NO_RENAMES);
  });
});

describe('reading a venue as its store is named now', () => {
  const renames = new Map([['old name', 'Showroom One'], ['older', 'Showroom One'], ['hall b', 'Hall C']]);

  it('a former name reads as the store name now; any other name as itself', () => {
    expect(currentVenueName(' OLD NAME ', renames)).toBe('Showroom One');
    expect(currentVenueName(' Showroom One ', renames)).toBe('Showroom One');
    expect(currentVenueName('Elsewhere', renames)).toBe('Elsewhere');
  });

  it('every name of the store: the name now first, then its former names', () => {
    expect(venueNamesOf('showroom one', renames)).toEqual(['showroom one', 'old name', 'older']);
    expect(venueNamesOf('Old Name', renames)).toEqual(['Showroom One', 'old name', 'older']);
    expect(venueNamesOf('Elsewhere', renames)).toEqual(['Elsewhere']);
    expect(venueNamesOf('Hall A', NO_RENAMES)).toEqual(['Hall A']);
  });
});
