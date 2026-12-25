import { describe, expect, it } from 'vitest';
import { CREW_CHECK_MAX, firstSettled, onTheRoad, parseBoardRowRef, parseCrewCheckRows, shapeCrewHistory, stopTypesForJob } from '../src/scm/lib/crew-history';

describe('crew history: which board row is asked for', () => {
  it('reads an SO, a DP job and a service-case leg', () => {
    expect(parseBoardRowRef({ type: 'so', id: 'SO-001' })).toEqual({ type: 'so', docNo: 'SO-001', doId: null });
    expect(parseBoardRowRef({ type: 'so', id: 'SO-001', doId: '3f2b6c1e-1111-4222-8333-944455556666' })).toMatchObject({ doId: '3f2b6c1e-1111-4222-8333-944455556666' });
    expect(parseBoardRowRef({ type: 'dp', id: '3f2b6c1e-1111-4222-8333-944455556666' })).toEqual({ type: 'dp', dpId: '3f2b6c1e-1111-4222-8333-944455556666' });
    expect(parseBoardRowRef({ type: 'assr', id: '42', jobKind: 'customer_pickup' })).toEqual({ type: 'assr', caseId: 42, jobKind: 'customer_pickup', seq: 1 });
    expect(parseBoardRowRef({ type: 'assr', id: '42', jobKind: 'delivery', seq: '3' })).toEqual({ type: 'assr', caseId: 42, jobKind: 'delivery', seq: 3 });
  });
  it('refuses a row it cannot name', () => {
    expect(parseBoardRowRef({ type: 'so', id: ' ' })).toBeNull();
    expect(parseBoardRowRef({ type: 'dp', id: 'DP-1' })).toBeNull();
    expect(parseBoardRowRef({ type: 'assr', id: '42' })).toBeNull();
    expect(parseBoardRowRef({ type: 'assr', id: 'x', jobKind: 'delivery' })).toBeNull();
    expect(parseBoardRowRef({ type: 'assr', id: '42', jobKind: 'delivery', seq: '0' })).toBeNull();
    expect(parseBoardRowRef({ type: 'other', id: '1' })).toBeNull();
  });
  it('maps a job kind to its stop types', () => {
    expect(stopTypesForJob('customer_pickup').length).toBeGreaterThan(0);
    expect(stopTypesForJob('nothing')).toEqual([]);
  });
});

describe('crew history: the driver has set off', () => {
  it('only a run started today counts', () => {
    expect(onTheRoad([{ status: 'IN_PROGRESS', trip_date: '2026-12-09' }], '2026-12-09')).toBe(true);
    expect(onTheRoad([{ status: 'IN_PROGRESS', trip_date: '2026-12-08' }], '2026-12-09')).toBe(false);
    expect(onTheRoad([{ status: 'PLANNED', trip_date: '2026-12-09' }], '2026-12-09')).toBe(false);
    expect(onTheRoad([], '2026-12-09')).toBe(false);
  });
});

describe('crew history: shape', () => {
  it('newest first, with the actor name, a script shows no name', () => {
    const out = shapeCrewHistory([
      { id: 1, changed_at: '2026-12-09T01:00:00Z', actor_user_id: 7, seat: 'driver_1', from_name: null, to_name: 'Ali' },
      { id: 2, changed_at: '2026-12-09T02:00:00Z', actor_user_id: null, seat: 'lorry', from_name: 'VAA1', to_name: 'VBB2' },
      { id: 3, changed_at: '2026-12-09T03:00:00Z', actor_user_id: 9, seat: 'helper_1', from_name: 'Bob', to_name: null },
    ], new Map([[7, 'Syu']]));
    expect(out.map((e) => e.id)).toEqual([3, 2, 1]);
    expect(out[0]!.by).toBe('User #9');
    expect(out[1]!.by).toBeNull();
    expect(out[2]).toMatchObject({ by: 'Syu', seat: 'driver_1', from: null, to: 'Ali' });
  });
});

describe('crew history: settled pay month', () => {
  it('reports the earliest approved month of the row runs, ignoring open ones', () => {
    expect(firstSettled([{ per: null }, { per: '2026-12' }, { per: '2026-11' }])).toBe('2026-11');
    expect(firstSettled([{ per: null }])).toBeNull();
    expect(firstSettled([])).toBeNull();
    expect(firstSettled([{ per: 'bad' }])).toBeNull();
  });
});

describe('parseCrewCheckRows', () => {
  it('parses each row like the history query and keeps the order', () => {
    expect(parseCrewCheckRows([
      { type: 'so', id: 'HC-SO-1' },
      { type: 'assr', id: 7, jobKind: 'delivery', seq: 2 },
      { type: 'bogus', id: 'x' },
    ])).toEqual([
      { type: 'so', docNo: 'HC-SO-1', doId: null },
      { type: 'assr', caseId: 7, jobKind: 'delivery', seq: 2 },
      null,
    ]);
  });
  it('refuses a body that is not 1..max rows', () => {
    expect(parseCrewCheckRows(undefined)).toBeNull();
    expect(parseCrewCheckRows([])).toBeNull();
    expect(parseCrewCheckRows(Array.from({ length: CREW_CHECK_MAX + 1 }, () => ({ type: 'so', id: 'A' })))).toBeNull();
  });
});

describe('crew-check route', () => {
  it('answers 400 to a body that is not JSON instead of treating it as no rows', async () => {
    const { crewCheckHandler } = await import('../src/scm/routes/delivery-planning-crew-history');
    const c = {
      req: { json: () => Promise.reject(new SyntaxError('Unexpected token')) },
      json: (body: unknown, status?: number) => ({ body, status: status ?? 200 }),
      get: () => { throw new Error('must not reach the database'); },
    };
    const res = await crewCheckHandler(c as unknown as Parameters<typeof crewCheckHandler>[0]) as unknown as { body: unknown; status: number };
    expect(res).toEqual({ body: { error: 'invalid_json' }, status: 400 });
  });
});
