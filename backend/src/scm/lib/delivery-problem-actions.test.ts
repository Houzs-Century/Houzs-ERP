import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';

const h = vi.hoisted(() => ({
  sb: null as unknown,
  statusCalls: [] as Array<{ id: string | undefined; body: unknown; companyId: unknown; bypassed: unknown }>,
  statusAnswer: null as null | { body: unknown; status: number },
  tables: {} as Record<string, Array<Record<string, unknown>>>,
}));

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => h.sb }));
vi.mock('../routes/delivery-orders-mfg', () => ({
  patchDeliveryOrderStatusHandler: async (c: { req: { param: (k: string) => string | undefined; json: () => Promise<unknown> }; get: (k: string) => unknown; json: (b: unknown, s?: number) => Response }) => {
    const id = c.req.param('id');
    const body = await c.req.json();
    h.statusCalls.push({ id, body, companyId: c.get('companyId'), bypassed: c.get('scmWriteBypassed') });
    if (h.statusAnswer) return c.json(h.statusAnswer.body, h.statusAnswer.status);
    const row = h.tables.delivery_orders!.find((d) => d.id === id)!;
    row.status = 'DELIVERED';
    row.customer_delivered_date = '2026-12-20';
    return c.json({ deliveryOrder: { id, status: 'DELIVERED' } });
  },
}));
const runInvoice = vi.fn();
vi.mock('./delivery-invoice-run', () => ({ runDeliveryInvoiceBestEffort: (...a: unknown[]) => runInvoice(...a) }));

import { countProblemDelivered, markProblemRescheduled, onServiceCaseCompleted } from './delivery-problem-actions';

const CO_A = 1;
const CO_B = 2;
const env = {} as Parameters<typeof countProblemDelivered>[0];

const issue = (over: Row = {}): Row => ({
  id: 'p1', company_id: CO_A, delivery_order_id: 'do-1', do_number: 'HC-DO-001', so_doc_no: 'HC-SO-001',
  kinds: ['gate_shut'], note: null, photo_keys: [], assr_case_id: null, assr_no: null, reported_by: 7,
  reported_at: '2026-12-18T09:30:00Z', holds_invoice: true, resolution: null, resolved_at: null, resolved_by: null, resolution_note: null,
  ...over,
});
const delivery = (over: Row = {}): Row => ({ id: 'do-1', company_id: CO_A, status: 'DISPATCHED', customer_delivered_date: null, ...over });

let tables: Record<string, Row[]>;
const setUp = (issues: Row[], dos: Row[]) => {
  tables = { delivery_issues: issues, delivery_orders: dos };
  h.tables = tables;
  h.statusCalls = [];
  h.sb = fakeSb(tables);
  return h.sb as Parameters<typeof countProblemDelivered>[1];
};

beforeEach(() => {
  h.statusCalls = [];
  h.statusAnswer = null;
  runInvoice.mockResolvedValue({ ok: true, status: 'invoiced', invoiceNumber: 'HC-SI-2612-001' });
});
afterEach(() => { vi.clearAllMocks(); });

describe('countProblemDelivered', () => {
  it('marks a held delivery delivered on the day the driver was there, settles the report and runs the invoice', async () => {
    const sb = setUp([issue()], [delivery()]);
    const r = await countProblemDelivered(env, sb, { companyId: CO_A, id: 'p1', byUserId: 9, houzsUser: { id: 9 }, note: 'Customer took it' });
    expect(r).toMatchObject({ ok: true, invoice: { status: 'invoiced' } });
    expect(h.statusCalls).toEqual([{ id: 'do-1', body: { status: 'DELIVERED', expectFrom: 'DISPATCHED' }, companyId: CO_A, bypassed: false }]);
    expect(tables.delivery_orders![0]).toMatchObject({ status: 'DELIVERED', customer_delivered_date: '2026-12-18' });
    expect(tables.delivery_issues![0]).toMatchObject({ resolution: 'counted', resolved_by: 9, resolution_note: 'Customer took it' });
    expect(runInvoice).toHaveBeenCalledWith(sb, { docNo: 'HC-SO-001', companyId: CO_A, actorId: null });
  });

  it('a delivery the office already marked delivered keeps its status and its own day', async () => {
    const sb = setUp([issue()], [delivery({ status: 'DELIVERED', customer_delivered_date: '2026-12-19' })]);
    const r = await countProblemDelivered(env, sb, { companyId: CO_A, id: 'p1', byUserId: 9, houzsUser: { id: 9 }, note: null });
    expect(r.ok).toBe(true);
    expect(h.statusCalls).toEqual([]);
    expect(tables.delivery_orders![0]!.customer_delivered_date).toBe('2026-12-19');
  });

  it('a report made after delivery is only marked handled: no delivery change, no invoice run', async () => {
    const sb = setUp([issue({ holds_invoice: false })], [delivery({ status: 'DELIVERED', customer_delivered_date: '2026-12-18' })]);
    const r = await countProblemDelivered(env, sb, { companyId: CO_A, id: 'p1', byUserId: 9, houzsUser: { id: 9 }, note: null });
    expect(r).toMatchObject({ ok: true, invoice: null });
    expect(h.statusCalls).toEqual([]);
    expect(runInvoice).not.toHaveBeenCalled();
    expect(tables.delivery_issues![0]!.resolution).toBe('counted');
  });

  it('refuses a cancelled delivery, a refused status change, a settled report and another company\'s report, settling nothing', async () => {
    let sb = setUp([issue()], [delivery({ status: 'CANCELLED' })]);
    expect(await countProblemDelivered(env, sb, { companyId: CO_A, id: 'p1', byUserId: 9, houzsUser: {}, note: null }))
      .toMatchObject({ ok: false, status: 409, error: 'do_cancelled' });
    expect(tables.delivery_issues![0]!.resolution).toBeNull();

    sb = setUp([issue()], [delivery()]);
    h.statusAnswer = { body: { error: 'over_delivery', reason: 'More than ordered.' }, status: 409 };
    expect(await countProblemDelivered(env, sb, { companyId: CO_A, id: 'p1', byUserId: 9, houzsUser: {}, note: null }))
      .toEqual({ ok: false, status: 409, error: 'over_delivery', reason: 'More than ordered.' });
    expect(tables.delivery_issues![0]!.resolution).toBeNull();
    expect(runInvoice).not.toHaveBeenCalled();

    sb = setUp([issue({ resolution: 'rescheduled' })], [delivery()]);
    expect(await countProblemDelivered(env, sb, { companyId: CO_A, id: 'p1', byUserId: 9, houzsUser: {}, note: null }))
      .toMatchObject({ ok: false, status: 409, error: 'already_settled' });

    sb = setUp([issue({ company_id: CO_B })], [delivery({ company_id: CO_B })]);
    expect(await countProblemDelivered(env, sb, { companyId: CO_A, id: 'p1', byUserId: 9, houzsUser: {}, note: null }))
      .toMatchObject({ ok: false, status: 404 });
    expect(h.statusCalls).toEqual([]);
  });
});

describe('markProblemRescheduled', () => {
  it('is recorded only once the delivery order is cancelled', async () => {
    let sb = setUp([issue()], [delivery()]);
    expect(await markProblemRescheduled(sb, { companyId: CO_A, id: 'p1', byUserId: 9, note: null }))
      .toMatchObject({ ok: false, status: 409, error: 'do_not_cancelled' });
    expect(tables.delivery_issues![0]!.resolution).toBeNull();

    sb = setUp([issue()], [delivery({ status: 'CANCELLED' })]);
    expect(await markProblemRescheduled(sb, { companyId: CO_A, id: 'p1', byUserId: 9, note: 'Next Tuesday' }))
      .toMatchObject({ ok: true, row: { resolution: 'rescheduled', resolved_by: 9, resolution_note: 'Next Tuesday' } });
  });

  it('a report made after delivery cannot be rescheduled', async () => {
    const sb = setUp([issue({ holds_invoice: false })], [delivery({ status: 'CANCELLED' })]);
    expect(await markProblemRescheduled(sb, { companyId: CO_A, id: 'p1', byUserId: 9, note: null }))
      .toMatchObject({ ok: false, status: 409, error: 'not_held' });
  });
});

describe('onServiceCaseCompleted', () => {
  it('counts each held Problem of the case delivered and runs its order\'s invoice; a refused delivery is logged and skipped', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setUp([
      issue({ assr_case_id: 31 }),
      issue({ id: 'p2', company_id: CO_B, delivery_order_id: 'do-2', so_doc_no: '2990-SO-001', assr_case_id: 31 }),
      issue({ id: 'p3', delivery_order_id: 'do-3', assr_case_id: 31, holds_invoice: false }),
      issue({ id: 'p4', delivery_order_id: 'do-4', assr_case_id: 32 }),
    ], [delivery(), delivery({ id: 'do-2', company_id: CO_B, status: 'CANCELLED' }), delivery({ id: 'do-3' }), delivery({ id: 'do-4' })]);
    await onServiceCaseCompleted(env, 31);
    expect(tables.delivery_issues!.map((r) => r.resolution)).toEqual(['case_closed', 'case_closed', null, null]);
    expect(tables.delivery_orders![0]).toMatchObject({ status: 'DELIVERED', customer_delivered_date: '2026-12-18' });
    expect(runInvoice).toHaveBeenCalledTimes(1);
    expect(runInvoice).toHaveBeenCalledWith(h.sb, { docNo: 'HC-SO-001', companyId: CO_A, actorId: null });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('not marked delivered'));
    log.mockRestore();
  });

  it('never throws: closing the case must not fail because of a delivery', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    h.sb = { from: () => { throw new Error('database down'); } };
    await expect(onServiceCaseCompleted(env, 31)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
