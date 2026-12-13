import { describe, expect, it } from 'vitest';
import {
  loadAllFairs, loadFairsAtVenue, loadFairsForEvent, loadFairsInWindow, loadKeyerFairs, loadLiveFairsByIds, type FairDb,
} from './fair-binding';
import { listEventOptions } from './event-tags';
import { isShowroomSql, notShowroomSql } from './showroom-project';
import { findLastEvent } from '../../services/eventForecastLoad';

/* A SHOWROOM IS NOT A FAIR (owner 2026-12-09). Its orders count by venue, so it
 * is never offered or detected as an order's fair, never a keyer's booth, and
 * never another fair's "last event". An order already linked to one still reads
 * its link, and a cost can still be tagged to it for as long as it is open. */

function recordingDb() {
  const sqls: string[] = [];
  const db = {
    prepare: (sql: string) => {
      sqls.push(sql);
      return { bind: (..._v: unknown[]) => ({ all: async () => ({ results: [] }) }) };
    },
  };
  return { db: db as unknown as FairDb & D1Database, sqls };
}

describe('the fair pickers and the fair detection leave Showroom projects out', () => {
  it('every candidate loader carries the not-a-showroom predicate', async () => {
    const { db, sqls } = recordingDb();
    await loadFairsInWindow(db, '', '2026-12-09');
    await loadAllFairs(db, '');
    await loadFairsAtVenue(db, '', 'Showroom One', '2026-12-09');
    await loadFairsForEvent(db, '', { venue: 'Showroom One', organizer: 'X', startDate: '2026-12-01', endDate: null });
    await loadKeyerFairs(db, '', 7, '2026-12-09');
    expect(sqls).toHaveLength(5);
    for (const sql of sqls) expect(sql).toContain(notShowroomSql('p'));
  });

  it('reading an existing link by id still sees it', async () => {
    const { db, sqls } = recordingDb();
    await loadLiveFairsByIds(db, '', [10]);
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).not.toContain(isShowroomSql('p'));
  });

  it('a Showroom project is no fair\'s last event', async () => {
    const { db, sqls } = recordingDb();
    await findLastEvent(db, { id: 1, company_id: 2, organizer: 'X', venue: 'Showroom One', start_date: '2026-12-01', brand: 'B' });
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).toContain(notShowroomSql('p'));
  });
});

describe('the cost-tag picker offers an open Showroom project in any month', () => {
  it('a showroom with no end date reads as running on; any other project with none as its start day', async () => {
    const { db, sqls } = recordingDb();
    await listEventOptions(db, '', { q: null, around: '2027-03-15' });
    expect(sqls[0]).toContain(`coalesce(p.end_date, CASE WHEN ${isShowroomSql('p')} THEN '9999-12-31' END, p.start_date) >= ?`);
  });
});
