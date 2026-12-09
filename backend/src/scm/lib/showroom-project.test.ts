import { describe, expect, it } from 'vitest';
import {
  isShowroomSql, loadShowrooms, monthSpan, monthsOfShowroom, notShowroomSql, projectOfOrder, unlinkedAtShowroomSql, atShowroomVenue,
  type ShowroomProject,
} from './showroom-project';

/* A Showroom project (owner 2026-12-09): one ongoing project per showroom; its
 * orders are the ones linked to it plus the unlinked ones sold at its venue
 * since it opened, read that way and never re-linked. */

const SHOWROOM_ONE: ShowroomProject = { id: 10, companyId: 2, venue: 'Showroom One', startDate: '2026-06-01', endDate: null };
const order = (o: Partial<Record<'project_id' | 'venue' | 'so_date' | 'company_id', unknown>>) =>
  ({ project_id: null, venue: 'Showroom One', so_date: '2026-07-15', company_id: 2, ...o });

describe('projectOfOrder — the project an order counts under', () => {
  it('an order linked to a project stays with it, whatever its venue', () => {
    expect(projectOfOrder(order({ project_id: 77 }), [SHOWROOM_ONE])).toBe(77);
    expect(projectOfOrder(order({ project_id: '78' }), [SHOWROOM_ONE])).toBe(78);
  });

  it('an unlinked order at the showroom venue counts under the showroom, case and outer spaces ignored', () => {
    expect(projectOfOrder(order({}), [SHOWROOM_ONE])).toBe(10);
    expect(projectOfOrder(order({ venue: '  SHOWROOM ONE ' }), [SHOWROOM_ONE])).toBe(10);
    expect(projectOfOrder(order({ so_date: '2026-06-01' }), [SHOWROOM_ONE])).toBe(10);
  });

  it('not before it opened, not after it closed, not at another venue, not of another company', () => {
    expect(projectOfOrder(order({ so_date: '2026-05-31' }), [SHOWROOM_ONE])).toBeNull();
    expect(projectOfOrder(order({ so_date: '2026-09-01' }), [{ ...SHOWROOM_ONE, endDate: '2026-08-31' }])).toBeNull();
    expect(projectOfOrder(order({ so_date: '2026-08-31' }), [{ ...SHOWROOM_ONE, endDate: '2026-08-31' }])).toBe(10);
    expect(projectOfOrder(order({ venue: 'Showroom Two' }), [SHOWROOM_ONE])).toBeNull();
    expect(projectOfOrder(order({ company_id: 1 }), [SHOWROOM_ONE])).toBeNull();
    expect(projectOfOrder(order({ venue: null }), [SHOWROOM_ONE])).toBeNull();
    expect(projectOfOrder(order({}), [{ ...SHOWROOM_ONE, venue: null }])).toBeNull();
  });

  it('atShowroomVenue: the venue the order list keeps, by the same rule', () => {
    expect(atShowroomVenue('  showroom ONE ', 'Showroom One')).toBe(true);
    expect(atShowroomVenue('Showroom One Annex', 'Showroom One')).toBe(false);
    expect(atShowroomVenue(null, 'Showroom One')).toBe(false);
  });

  it('two showroom projects at one venue: the later-started one that holds the date', () => {
    const reopened: ShowroomProject = { ...SHOWROOM_ONE, id: 11, startDate: '2027-01-01' };
    const closed: ShowroomProject = { ...SHOWROOM_ONE, endDate: '2026-12-31' };
    expect(projectOfOrder(order({ so_date: '2027-02-01' }), [closed, reopened])).toBe(11);
    expect(projectOfOrder(order({ so_date: '2026-12-31' }), [closed, reopened])).toBe(10);
    expect(projectOfOrder(order({ so_date: '2027-02-01' }), [SHOWROOM_ONE, reopened])).toBe(11);
  });
});

describe('monthsOfShowroom / monthSpan — one Project Overview row per month', () => {
  it('every month from the opening month to this month', () => {
    expect(monthsOfShowroom(SHOWROOM_ONE, '2026-12-09')).toEqual(['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(monthsOfShowroom({ startDate: '2026-11-20', endDate: null }, '2027-01-05')).toEqual(['2026-11', '2026-12', '2027-01']);
  });

  it('stops at its end date; none before it opens', () => {
    expect(monthsOfShowroom({ startDate: '2026-10-29', endDate: '2026-11-30' }, '2026-12-09')).toEqual(['2026-10', '2026-11']);
    expect(monthsOfShowroom({ startDate: '2027-01-01', endDate: null }, '2026-12-09')).toEqual([]);
  });

  it('a month row runs the whole month, cut to the opening and closing day', () => {
    expect(monthSpan(SHOWROOM_ONE, '2026-07')).toEqual({ startDate: '2026-07-01', endDate: '2026-07-31' });
    expect(monthSpan({ startDate: '2026-10-29', endDate: null }, '2026-10')).toEqual({ startDate: '2026-10-29', endDate: '2026-10-31' });
    expect(monthSpan({ startDate: '2026-06-01', endDate: '2027-02-10' }, '2027-02')).toEqual({ startDate: '2027-02-01', endDate: '2027-02-10' });
    expect(monthSpan(SHOWROOM_ONE, '2026-05')).toEqual({ startDate: '2026-05-01', endDate: '2026-05-31' });
  });
});

describe('the SQL a showroom reads by', () => {
  it('unlinked orders at its venue, in its company and period', () => {
    expect(unlinkedAtShowroomSql(SHOWROOM_ONE)).toEqual({
      sql: '(project_id IS NULL AND company_id = ? AND lower(btrim(venue)) = lower(?) AND so_date >= ?)',
      binds: [2, 'Showroom One', '2026-06-01'],
    });
    expect(unlinkedAtShowroomSql({ ...SHOWROOM_ONE, endDate: '2026-12-31' })?.binds).toEqual([2, 'Showroom One', '2026-06-01', '2026-12-31']);
    expect(unlinkedAtShowroomSql({ ...SHOWROOM_ONE, venue: null })).toBeNull();
  });

  it('is / is not a showroom, by the type slug', () => {
    expect(isShowroomSql('p')).toBe("EXISTS (SELECT 1 FROM project_event_types st WHERE st.id = p.event_type_id AND st.slug = 'showroom')");
    expect(notShowroomSql('p')).toBe(`NOT ${isShowroomSql('p')}`);
  });

  it('loadShowrooms reads the showrooms among the ids, in the company; one with no start date is left out', async () => {
    const calls: Array<{ sql: string; binds: unknown[] }> = [];
    const db = {
      prepare: (sql: string) => ({
        bind: (...binds: unknown[]) => ({
          all: async () => {
            calls.push({ sql, binds });
            return { results: [
              { id: 10, companyid: 2, venue: ' Showroom One ', startdate: '2026-06-01', enddate: null },
              { id: 12, companyid: 2, venue: 'Showroom Two', startdate: null, enddate: null },
            ] };
          },
        }),
      }),
    } as unknown as D1Database;
    const got = await loadShowrooms(db, [10, 12, 10], 2);
    expect([...got.values()]).toEqual([{ id: 10, companyId: 2, venue: 'Showroom One', startDate: '2026-06-01', endDate: null }]);
    expect(calls[0]!.sql).toContain(isShowroomSql('p'));
    expect(calls[0]!.sql).toContain('p.company_id = ?');
    expect(calls[0]!.binds).toEqual([10, 12, 2]);
    expect((await loadShowrooms(db, [], 2)).size).toBe(0);
    expect(calls).toHaveLength(1);
  });
});
