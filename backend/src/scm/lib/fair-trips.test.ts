import { describe, expect, it } from 'vitest';
import { chargesByFair, readFairTrips } from './fair-trips';
import { notShowroomSql } from './showroom-project';

/* Owner 2026-12-10 「修」: a Showroom project is no fair for the setup / dismantle
   trips. Before, a showroom got an in-house setup trip on its first day, charged
   to its own Transport and counted as Set/Dismantle Income on the Logistics P&L,
   and the P&L counted all its sales as fair sales in its first month. */

type Project = {
  id: number; code: string; name: string; state: string; venue: string;
  startdate: string; enddate: string | null; brand: string; showroom: boolean;
};

const SHOWROOM: Project = {
  id: 11, code: 'SHOWROOM-ONE', name: 'Showroom One', state: 'Selangor', venue: 'Showroom One',
  startdate: '2026-12-01', enddate: null, brand: 'Brand', showroom: true,
};
const FAIR: Project = {
  id: 12, code: 'FAIR-HALL', name: 'Fair at the Hall', state: 'Selangor', venue: 'Fair Hall',
  startdate: '2026-12-01', enddate: '2026-12-07', brand: 'Brand', showroom: false,
};

const dbHonouringTheShowroomFilterElseEmpty = (projects: readonly Project[]) => ({
  prepare: (sql: string) => ({
    bind: (..._binds: unknown[]) => ({
      all: async <T>() => {
        if (!/FROM projects p/.test(sql)) return { results: [] as T[] };
        const kept = sql.includes(notShowroomSql('p')) ? projects.filter((p) => !p.showroom) : projects;
        return { results: kept.map(({ showroom: _type, ...row }) => ({ ...row, totalsales: null })) as T[] };
      },
    }),
  }),
});

describe('readFairTrips leaves Showroom projects out', () => {
  it('the Logistics P&L range read: the fair keeps its trips, the showroom is no fair and has no trip', async () => {
    const read = await readFairTrips(dbHonouringTheShowroomFilterElseEmpty([SHOWROOM, FAIR]), 2, { from: '2026-12-01', to: '2026-12-31' });
    if (!read.ok) throw new Error(read.reason);
    expect(read.fairs.map((f) => f.id)).toEqual([FAIR.id]);
    expect(read.trips.map((t) => t.key)).toEqual(['setup|FAIRHALL|2026-12-01', 'dismantle|FAIRHALL|2026-12-07']);
    expect(read.trips.flatMap((t) => t.fairs.map((f) => f.id))).not.toContain(SHOWROOM.id);
  });

  it("a project's own books: the showroom is charged nothing, the fair opening the same day still is", async () => {
    const showroom = await readFairTrips(dbHonouringTheShowroomFilterElseEmpty([SHOWROOM, FAIR]), 2, { projectIds: [SHOWROOM.id] });
    if (!showroom.ok) throw new Error(showroom.reason);
    expect(chargesByFair(showroom.trips).get(SHOWROOM.id)).toBeUndefined();

    const fair = await readFairTrips(dbHonouringTheShowroomFilterElseEmpty([SHOWROOM, FAIR]), 2, { projectIds: [FAIR.id] });
    if (!fair.ok) throw new Error(fair.reason);
    expect(chargesByFair(fair.trips).get(FAIR.id)?.map((ch) => [ch.kind, ch.sen])).toEqual([['setup', 40000], ['dismantle', 40000]]);
  });

  it('every projects read that names fairs carries the Showroom filter', async () => {
    const seen: string[] = [];
    const db = dbHonouringTheShowroomFilterElseEmpty([SHOWROOM, FAIR]);
    const spy = { prepare: (sql: string) => { seen.push(sql); return db.prepare(sql); } };
    await readFairTrips(spy, 2, { from: '2026-12-01', to: '2026-12-31' });
    await readFairTrips(spy, 2, { projectIds: [SHOWROOM.id] });
    const fairReads = seen.filter((sql) => /FROM projects p/.test(sql) && /p\.id AS id/.test(sql));
    expect(fairReads).toHaveLength(2);
    for (const sql of fairReads) expect(sql).toContain(notShowroomSql('p'));
  });
});
