import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deliveryPlanningBoardHandler } from './delivery-planning';
import { projectLegOnBoard } from '../lib/delivery-planning-board-reads';
import * as fx from './delivery-planning.bands.fixture';

type Prepared = { sql: string; binds: unknown[] };

const original = fx.fixtureD1.prepare;
let seen: Prepared[] = [];
let crew: Record<string, unknown> = {};

function recordingPrepare(sql: string, binds: unknown[] = []) {
  const entry: Prepared = { sql, binds };
  const inner = original(sql);
  return {
    bind: (...args: unknown[]) => recordingPrepare(sql, args),
    first: async () => { seen.push(entry); return inner.first(); },
    all: async () => {
      seen.push(entry);
      const res = await inner.all();
      return /\bprojects\b/i.test(sql) ? { results: res.results.map((r) => ({ ...r, ...crew })) } : res;
    },
  };
}

const projectReads = () => seen.filter((p) => /\bFROM projects\b/i.test(p.sql));
const keys = (body: Record<string, unknown>) => (body.orders as Array<{ so_doc_no: string }>).map((o) => o.so_doc_no);

describe('delivery-planning board: projects read over the pooler', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(fx.FIXED_NOW);
    seen = [];
    crew = {};
    (fx.fixtureD1 as { prepare: typeof recordingPrepare }).prepare = recordingPrepare;
  });
  afterEach(() => {
    (fx.fixtureD1 as { prepare: typeof original }).prepare = original;
    vi.useRealTimers();
  });

  it('a driver board reads projects once and matches their crew from that read, not once per project', async () => {
    crew = { setup_crew: '[{"name":"Ali","phone":"012"}]' };
    const { status, body } = await fx.runBoard(deliveryPlanningBoardHandler, 'driver', '?region=ALL&state=ALL');
    expect(status).toBe(200);
    expect(keys(body)).toContain('PRJ:10#SETUP');
    expect(keys(body)).not.toContain('PRJ:10#DISMANTLE');
    expect(projectReads()).toHaveLength(1);
  });

  it('band 1 reads only projects with a leg date inside the band', async () => {
    const { body } = await fx.runBoard(deliveryPlanningBoardHandler, 'office', '?band=1&page=0');
    expect(keys(body)).toContain('PRJ:10#SETUP');
    const [read] = projectReads();
    expect(read.sql).toMatch(/substr\(p\.setup_start_at, 1, 10\) BETWEEN \? AND \?/);
    expect(read.binds).toEqual(['2026-10-26', '2026-11-25', '2026-10-26', '2026-11-25']);
  });

  it('band 2 binds both sides of today', async () => {
    await fx.runBoard(deliveryPlanningBoardHandler, 'office', '?band=2&page=0');
    expect(projectReads()[0].binds).toEqual(['2026-10-11', '2026-10-25', '2026-10-11', '2026-10-25', '2026-11-26', '2026-12-10', '2026-11-26', '2026-12-10']);
  });

  it('reads confirmed projects only, so a pending or cancelled event has no row', async () => {
    await fx.runBoard(deliveryPlanningBoardHandler, 'office', '?region=ALL&state=ALL');
    expect(projectReads()[0].sql).toMatch(/AND p\.status = 'confirmed'/);
  });

  it('the tab counts read confirmed projects only, the same as the board they count', async () => {
    await fx.runBoard(deliveryPlanningBoardHandler, 'office', '?counts_only=1');
    expect(projectReads()).toHaveLength(1);
    expect(projectReads()[0].sql).toMatch(/AND p\.status = 'confirmed'/);
  });

  it('on Tuesday 10 Nov lists a setup up to Sunday 22 Nov, and not one the week after', async () => {
    crew = { setup_start_at: '2026-11-22' };
    expect(keys((await fx.runBoard(deliveryPlanningBoardHandler, 'office', '?region=ALL&state=ALL')).body)).toContain('PRJ:10#SETUP');
    crew = { setup_start_at: '2026-11-23' };
    const later = keys((await fx.runBoard(deliveryPlanningBoardHandler, 'office', '?region=ALL&state=ALL')).body);
    expect(later).not.toContain('PRJ:10#SETUP');
    expect(later).toContain('PRJ:10#DISMANTLE');
  });

  it('a setup on Friday 18 Dec is on the board from Monday 7 Dec', () => {
    expect(projectLegOnBoard('2026-12-18', '2026-12-06')).toBe(false);
    for (const leg of ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-20']) expect(projectLegOnBoard(leg, '2026-12-07')).toBe(true);
    expect(projectLegOnBoard('2026-12-21', '2026-12-13')).toBe(false);
    expect(projectLegOnBoard('2026-12-21', '2026-12-14')).toBe(true);
    expect(projectLegOnBoard('2026-08-01', '2026-12-07')).toBe(true);
  });

  it.each(['?band=5&page=0', '?region=ALL&state=ALL', '?counts_only=1'])('%s still reads every project', async (qs) => {
    await fx.runBoard(deliveryPlanningBoardHandler, 'office', qs);
    const [read] = projectReads();
    expect(read.binds).toEqual([]);
    expect(read.sql).not.toMatch(/BETWEEN/);
  });
});
