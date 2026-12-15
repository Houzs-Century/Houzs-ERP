// G5 (owner 2026-12-10, Option A): the board's per-leg Delivered mark closes the
// case in exactly ONE shape — the first-trip delivery leg, marked Delivered, while
// the case is still at stage pending_delivery_service — mirroring the crew-POD path
// (advanceServiceCase in delivery-job-progress.ts) byte for byte: transitionStage to
// completed + sendCompletionSurvey. Every other leg / status / stage stays leg-only
// (the deliberate split, owner 2026-11-06). These tests pin that one exception and,
// just as hard, the four shapes that must NOT close the case.
import { beforeEach, describe, expect, test, vi } from 'vitest';

const assrSvc = vi.hoisted(() => ({
  logActivity: vi.fn(async () => undefined),
  transitionStage: vi.fn(async () => true),
}));
const surveySvc = vi.hoisted(() => ({ sendCompletionSurvey: vi.fn(async () => undefined) }));
vi.mock('../src/services/assr', () => assrSvc);
vi.mock('../src/services/assrCompletionSurvey', () => surveySvc);

import { writeAssrLegStatus, writeAssrExtraLegStatus } from '../src/scm/lib/delivery-planning-nonso-edit';

/* A fake D1: the UPDATE reports one changed row (unless `changes: 0` is asked for),
   and the stage SELECT answers from `stage`. Every statement is recorded so the test
   can prove the stage read fires ONLY for the one close-eligible shape. */
function fakeDb(opts: { stage?: string | null; changes?: number } = {}) {
  const ran: string[] = [];
  const db = {
    ran,
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async first() { ran.push(`FIRST ${sql.replace(/\s+/g, ' ').trim()} :: ${JSON.stringify(args)}`); return { stage: opts.stage ?? null }; },
        async run() { ran.push(`RUN ${sql.replace(/\s+/g, ' ').trim()} :: ${JSON.stringify(args)}`); return { meta: { changes: opts.changes ?? 1 } }; },
      };
      return stmt;
    },
  };
  return db;
}

function ctx(db: ReturnType<typeof fakeDb>, userId: number | null = 7) {
  const store: Record<string, unknown> = { houzsUser: userId == null ? null : { id: userId } };
  return { env: { DB: db }, get: (k: string) => store[k] } as never;
}

const readStage = (db: ReturnType<typeof fakeDb>) => db.ran.filter((s) => s.startsWith('FIRST SELECT stage FROM assr_cases'));

beforeEach(() => { for (const f of [...Object.values(assrSvc), ...Object.values(surveySvc)]) f.mockClear(); });

describe('G5: the board Delivered mark closes only the first-trip delivery at pending_delivery_service', () => {
  test('(a) first-trip delivery Delivered at pending_delivery_service closes the case and sends the survey', async () => {
    const db = fakeDb({ stage: 'pending_delivery_service' });
    const r = await writeAssrLegStatus(ctx(db), 31, 'delivery', 'delivered', 'Faslie');
    expect(r.status).toBe(200);
    expect(assrSvc.transitionStage).toHaveBeenCalledWith(expect.anything(), 31, 'completed', 7, 'Delivered on the board', undefined, undefined);
    expect(surveySvc.sendCompletionSurvey).toHaveBeenCalledWith(expect.anything(), 31, undefined);
    // The close reuses the user id off the context, exactly as the POD path does.
    expect(readStage(db)).toHaveLength(1);
  });

  test('(b) a 2nd/3rd-trip delivery leg marked Delivered is leg-only and never closes the case', async () => {
    const db = fakeDb({ stage: 'pending_delivery_service' });
    const r = await writeAssrExtraLegStatus(ctx(db), 31, 501, 'delivery #2', 'delivered', 'Faslie');
    expect(r.status).toBe(200);
    expect(assrSvc.transitionStage).not.toHaveBeenCalled();
    expect(surveySvc.sendCompletionSurvey).not.toHaveBeenCalled();
    expect(readStage(db)).toHaveLength(0);
  });

  test('(c) a first-trip delivery Delivered at any OTHER stage stays leg-only', async () => {
    for (const stage of ['pending_item_ready', 'under_verification', 'completed', 'voided']) {
      const db = fakeDb({ stage });
      const r = await writeAssrLegStatus(ctx(db), 31, 'delivery', 'delivered', 'Faslie');
      expect(r.status).toBe(200);
    }
    expect(assrSvc.transitionStage).not.toHaveBeenCalled();
    expect(surveySvc.sendCompletionSurvey).not.toHaveBeenCalled();
  });

  test('(d) Cancelled and pending on the first-trip delivery leg are leg-only — no close, no survey, no stage read', async () => {
    for (const status of ['cancelled', 'pending'] as const) {
      const db = fakeDb({ stage: 'pending_delivery_service' });
      const r = await writeAssrLegStatus(ctx(db), 31, 'delivery', status, 'Faslie');
      expect(r.status).toBe(200);
      expect(readStage(db)).toHaveLength(0);
    }
    expect(assrSvc.transitionStage).not.toHaveBeenCalled();
    expect(surveySvc.sendCompletionSurvey).not.toHaveBeenCalled();
  });

  test('a non-delivery leg (pickup / inspection) marked Delivered never closes the case', async () => {
    for (const kind of ['customer_pickup', 'inspection'] as const) {
      const db = fakeDb({ stage: 'pending_delivery_service' });
      await writeAssrLegStatus(ctx(db), 31, kind, 'delivered', 'Faslie');
      expect(readStage(db)).toHaveLength(0);
    }
    expect(assrSvc.transitionStage).not.toHaveBeenCalled();
    expect(surveySvc.sendCompletionSurvey).not.toHaveBeenCalled();
  });

  test('a delivery write that matches no row is 404 and closes nothing', async () => {
    const db = fakeDb({ stage: 'pending_delivery_service', changes: 0 });
    const r = await writeAssrLegStatus(ctx(db), 999, 'delivery', 'delivered', 'Faslie');
    expect(r.status).toBe(404);
    expect(assrSvc.transitionStage).not.toHaveBeenCalled();
    expect(surveySvc.sendCompletionSurvey).not.toHaveBeenCalled();
  });
});
