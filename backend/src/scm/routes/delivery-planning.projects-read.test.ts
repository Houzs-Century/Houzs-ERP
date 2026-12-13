import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deliveryPlanningBoardHandler } from './delivery-planning';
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

  it.each(['?band=5&page=0', '?region=ALL&state=ALL', '?counts_only=1'])('%s still reads every project', async (qs) => {
    await fx.runBoard(deliveryPlanningBoardHandler, 'office', qs);
    const [read] = projectReads();
    expect(read.binds).toEqual([]);
    expect(read.sql).not.toMatch(/BETWEEN/);
  });
});
