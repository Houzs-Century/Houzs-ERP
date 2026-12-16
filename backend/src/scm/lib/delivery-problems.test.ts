import { beforeEach, describe, expect, it, vi } from 'vitest';

const runDeliveryInvoiceBestEffort = vi.fn();
vi.mock('./delivery-invoice-run', () => ({ runDeliveryInvoiceBestEffort: (...a: unknown[]) => runDeliveryInvoiceBestEffort(...a) }));
const patchDeliveryOrderStatusHandler = vi.fn();
vi.mock('../routes/delivery-orders-mfg', () => ({ patchDeliveryOrderStatusHandler: (...a: unknown[]) => patchDeliveryOrderStatusHandler(...a) }));
let serviceSb: unknown = null;
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => serviceSb }));

import {
  OPEN_PROBLEMS_FILTER, doProblemFlow, problemNotice, problemRecipients, problemState, reportDayOf, settleProblem, type ProblemIssueRow,
} from './delivery-problems';
import { countProblemDelivered, markDoDeliveredAsOffice, markProblemRescheduled, onServiceCaseCompleted } from './delivery-problem-actions';
import type { Env } from '../env';

type Q = { table: string; op: string; filters: Array<[string, string, unknown]>; payload: unknown };

function fakeSb(answer: (q: Q) => { data: unknown; error: { message: string } | null }) {
  const queries: Q[] = [];
  return {
    queries,
    from(table: string) {
      const q: Q = { table, op: 'select', filters: [], payload: null };
      queries.push(q);
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'order', 'limit']) b[m] = () => b;
      for (const m of ['update', 'insert', 'delete']) b[m] = (payload: unknown) => { q.op = m; q.payload = payload; return b; };
      for (const m of ['eq', 'is', 'in', 'or']) b[m] = (col: string, v: unknown) => { q.filters.push([m, col, v]); return b; };
      b.maybeSingle = async () => answer(q);
      b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(answer(q)).then(res, rej);
      return b;
    },
  };
}

const issue = (over: Partial<ProblemIssueRow> = {}): ProblemIssueRow => ({
  id: 'iss-1', company_id: 2, delivery_order_id: 'do-1', do_number: '2990-DO-2612-001', so_doc_no: '2990-SO-2612-001',
  kinds: ['wrong_item'], note: null, photo_keys: [], assr_case_id: null, assr_no: null, reported_by: 7,
  reported_at: '2026-12-18T17:30:00Z', holds_invoice: true, resolution: null, resolved_at: null, resolved_by: null, resolution_note: null,
  ...over,
});
const env = {} as Env;

beforeEach(() => {
  vi.clearAllMocks();
  runDeliveryInvoiceBestEffort.mockResolvedValue({ ok: true, status: 'invoiced', invoiceNumber: '2990-SI-2612-010' });
  patchDeliveryOrderStatusHandler.mockImplementation(async (c: { json: (b: unknown, s?: number) => Response }) => c.json({ ok: true }, 200));
});

describe('doProblemFlow', () => {
  const settingsAnswer = (row: unknown, reasons: unknown[] = []) => (q: Q) =>
    (q.table === 'acc_company_settings' ? { data: row, error: null } : { data: reasons, error: null });

  it('a delivery with no company has the flow off and reads nothing', async () => {
    const sb = fakeSb(() => { throw new Error('no read expected'); });
    expect(await doProblemFlow(sb, null, '2026-12-20')).toEqual({ ok: true, value: { activeToday: false, reasons: [] } });
    expect(sb.queries).toHaveLength(0);
  });

  it('runs from the start day of the delivery\'s own company, with its own list', async () => {
    const sb = fakeSb(settingsAnswer(
      { delivery_invoice_flow_enabled: true, delivery_invoice_flow_from: '2026-12-20' },
      [{ code: 'gate_shut', label: 'Gate shut', needs_note: false, active: true, sort_order: 1 }],
    ));
    const before = await doProblemFlow(sb, 2, '2026-12-19');
    const from = await doProblemFlow(sb, 2, '2026-12-20');
    expect(before).toMatchObject({ ok: true, value: { activeToday: false } });
    expect(from).toMatchObject({ ok: true, value: { activeToday: true, reasons: [{ code: 'gate_shut', label: 'Gate shut' }] } });
    expect(sb.queries.every((q) => q.filters.some(([op, col, v]) => op === 'eq' && col === 'company_id' && v === 2))).toBe(true);
  });

  it('switched off, or never set, is off', async () => {
    const off = fakeSb(settingsAnswer({ delivery_invoice_flow_enabled: false, delivery_invoice_flow_from: '2026-12-01' }));
    const unset = fakeSb(settingsAnswer(null));
    expect(await doProblemFlow(off, 2, '2026-12-20')).toMatchObject({ ok: true, value: { activeToday: false } });
    expect(await doProblemFlow(unset, 2, '2026-12-20')).toMatchObject({ ok: true, value: { activeToday: false } });
  });

  it('a settings read that fails is reported, not taken as off', async () => {
    const sb = fakeSb(() => ({ data: null, error: { message: 'timeout' } }));
    expect(await doProblemFlow(sb, 2, '2026-12-20')).toEqual({ ok: false, reason: 'timeout' });
  });
});

describe('problemState', () => {
  it('needs a decision until a held Problem is settled; a case alone only parks it', () => {
    expect(problemState({ holds_invoice: true, resolution: null, assr_case_id: null })).toBe('decide');
    expect(problemState({ holds_invoice: true, resolution: null, assr_case_id: 9 })).toBe('waiting_case');
    expect(problemState({ holds_invoice: true, resolution: 'counted', assr_case_id: null })).toBe('handled');
  });
  it('treats a report made after delivery as handled once a case is opened', () => {
    expect(problemState({ holds_invoice: false, resolution: null, assr_case_id: null })).toBe('decide');
    expect(problemState({ holds_invoice: false, resolution: null, assr_case_id: 9 })).toBe('handled');
  });
  it('lists open reports as held or caseless', () => {
    expect(OPEN_PROBLEMS_FILTER).toBe('holds_invoice.eq.true,assr_case_id.is.null');
  });
});

describe('reportDayOf', () => {
  it('is the Malaysia day the driver reported on', () => {
    expect(reportDayOf({ reported_at: '2026-12-18T17:30:00Z' })).toBe('2026-12-19');
  });
});

describe('problemNotice', () => {
  it('tells Operation what to decide, in English', () => {
    const n = problemNotice({ doNumber: 'DO-1', soDocNo: 'SO-1', customer: 'ALI', labels: ['Wrong item', 'Damaged'], note: 'Leg broken', reporter: 'Ah Seng', holds: true });
    expect(n.title).toBe('Delivery problem: DO-1');
    expect(n.body).toContain('Ah Seng pressed Problem at ALI (SO SO-1): Wrong item, Damaged.');
    expect(n.body).toContain('Note: Leg broken');
    expect(n.body).toContain('count as delivered, open a service case, or reschedule');
    expect(n.body).not.toMatch(/[　-鿿＀-￯]/);
  });
  it('words a report made after delivery as one that holds nothing', () => {
    const n = problemNotice({ doNumber: null, soDocNo: null, customer: null, labels: ['Other'], note: null, reporter: null, holds: false });
    expect(n.title).toBe('Delivery problem: a delivery');
    expect(n.body).toContain('The driver reported a problem: Other.');
    expect(n.body).toContain('The delivery stays delivered.');
  });
});

describe('problemRecipients', () => {
  it('asks for active holders of the capability, once each', async () => {
    let sql = '';
    let bound: unknown[] = [];
    const db = { prepare: (s: string) => { sql = s; return { bind: (...b: unknown[]) => { bound = b; return { all: async () => ({ results: [{ id: 3 }, { id: '3' }, { id: 5 }, { id: null }] }) }; } }; } };
    const ids = await problemRecipients({ DB: db } as unknown as Env, null);
    expect(ids).toEqual([3, 5]);
    expect(bound).toEqual(['scm.do.problems']);
    expect(sql).toContain("COALESCE(u.status, 'active') = 'active'");
  });
});

describe('settleProblem', () => {
  it('settles an unsettled report of the company once', async () => {
    const sb = fakeSb(() => ({ data: issue({ resolution: 'counted' }), error: null }));
    const r = await settleProblem(sb, { companyId: 2, id: 'iss-1', resolution: 'counted', by: 7, note: null, at: '2026-12-19T01:00:00Z' });
    expect(r).toMatchObject({ ok: true, row: { resolution: 'counted' } });
    expect(sb.queries[0]!.filters).toEqual([['eq', 'id', 'iss-1'], ['eq', 'company_id', 2], ['is', 'resolution', null]]);
  });
  it('says so when someone settled it first', async () => {
    const sb = fakeSb(() => ({ data: null, error: null }));
    expect(await settleProblem(sb, { companyId: 2, id: 'iss-1', resolution: 'counted', by: 7, note: null, at: 'x' }))
      .toMatchObject({ ok: false, status: 409, error: 'already_settled' });
  });
});

describe('markDoDeliveredAsOffice', () => {
  it('refuses a cancelled delivery order', async () => {
    const sb = fakeSb(() => ({ data: { status: 'CANCELLED', customer_delivered_date: null }, error: null }));
    expect(await markDoDeliveredAsOffice(env, sb, { doId: 'do-1', companyId: 2, deliveredDay: '2026-12-19', houzsUser: undefined }))
      .toMatchObject({ ok: false, status: 409, error: 'do_cancelled' });
    expect(patchDeliveryOrderStatusHandler).not.toHaveBeenCalled();
  });
  it('goes through the status writer, then dates the delivery the day the driver was there', async () => {
    const sb = fakeSb((q) => ({ data: q.op === 'select' ? { status: 'DISPATCHED', customer_delivered_date: null } : null, error: null }));
    expect(await markDoDeliveredAsOffice(env, sb, { doId: 'do-1', companyId: 2, deliveredDay: '2026-12-19', houzsUser: { id: 7 } })).toEqual({ ok: true });
    expect(patchDeliveryOrderStatusHandler).toHaveBeenCalledTimes(1);
    const c = patchDeliveryOrderStatusHandler.mock.calls[0]![0] as { req: { json: () => Promise<unknown>; param: (k: string) => unknown }; get: (k: string) => unknown };
    expect(await c.req.json()).toEqual({ status: 'DELIVERED', expectFrom: 'DISPATCHED' });
    expect(c.req.param('id')).toBe('do-1');
    expect(c.get('companyId')).toBe(2);
    const update = sb.queries.find((q) => q.op === 'update')!;
    expect(update.payload).toEqual({ customer_delivered_date: '2026-12-19' });
    expect(update.filters).toContainEqual(['eq', 'company_id', 2]);
  });
  it('passes on the status writer refusal', async () => {
    patchDeliveryOrderStatusHandler.mockImplementation(async (c: { json: (b: unknown, s?: number) => Response }) => c.json({ error: 'stock_short', reason: 'Not enough stock' }, 409));
    const sb = fakeSb(() => ({ data: { status: 'LOADED', customer_delivered_date: null }, error: null }));
    expect(await markDoDeliveredAsOffice(env, sb, { doId: 'do-1', companyId: 2, deliveredDay: '2026-12-19', houzsUser: undefined }))
      .toEqual({ ok: false, status: 409, error: 'stock_short', reason: 'Not enough stock' });
  });
});

describe('countProblemDelivered', () => {
  it('marks a held delivery delivered, settles the Problem and runs the invoice', async () => {
    const sb = fakeSb((q) => {
      if (q.table === 'delivery_issues') return { data: q.op === 'update' ? issue({ resolution: 'counted' }) : issue(), error: null };
      return { data: q.op === 'select' ? { status: 'DISPATCHED', customer_delivered_date: null } : null, error: null };
    });
    const r = await countProblemDelivered(env, sb, { companyId: 2, id: 'iss-1', byUserId: 7, houzsUser: { id: 7 }, note: null });
    expect(r).toMatchObject({ ok: true, row: { resolution: 'counted' }, invoice: { status: 'invoiced' } });
    expect(patchDeliveryOrderStatusHandler).toHaveBeenCalledTimes(1);
    expect(runDeliveryInvoiceBestEffort).toHaveBeenCalledWith(sb, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null });
  });
  it('only marks a report made after delivery handled', async () => {
    const sb = fakeSb((q) => ({ data: q.op === 'update' ? issue({ holds_invoice: false, resolution: 'counted' }) : issue({ holds_invoice: false }), error: null }));
    const r = await countProblemDelivered(env, sb, { companyId: 2, id: 'iss-1', byUserId: 7, houzsUser: undefined, note: null });
    expect(r).toMatchObject({ ok: true, invoice: null });
    expect(patchDeliveryOrderStatusHandler).not.toHaveBeenCalled();
    expect(runDeliveryInvoiceBestEffort).not.toHaveBeenCalled();
  });
  it('refuses a report already settled', async () => {
    const sb = fakeSb(() => ({ data: issue({ resolution: 'rescheduled' }), error: null }));
    expect(await countProblemDelivered(env, sb, { companyId: 2, id: 'iss-1', byUserId: 7, houzsUser: undefined, note: null }))
      .toMatchObject({ ok: false, status: 409, error: 'already_settled' });
  });
});

describe('markProblemRescheduled', () => {
  it('needs the delivery order cancelled first', async () => {
    const sb = fakeSb((q) => ({ data: q.table === 'delivery_issues' ? issue() : { status: 'DISPATCHED' }, error: null }));
    expect(await markProblemRescheduled(sb, { companyId: 2, id: 'iss-1', byUserId: 7, note: null }))
      .toMatchObject({ ok: false, status: 409, error: 'do_not_cancelled' });
  });
  it('settles once the delivery order is cancelled', async () => {
    const sb = fakeSb((q) => {
      if (q.table === 'delivery_issues') return { data: q.op === 'update' ? issue({ resolution: 'rescheduled' }) : issue(), error: null };
      return { data: { status: 'CANCELLED' }, error: null };
    });
    expect(await markProblemRescheduled(sb, { companyId: 2, id: 'iss-1', byUserId: 7, note: 'New DO tomorrow' }))
      .toMatchObject({ ok: true, row: { resolution: 'rescheduled' } });
  });
  it('refuses a report made after delivery', async () => {
    const sb = fakeSb(() => ({ data: issue({ holds_invoice: false }), error: null }));
    expect(await markProblemRescheduled(sb, { companyId: 2, id: 'iss-1', byUserId: 7, note: null }))
      .toMatchObject({ ok: false, status: 409, error: 'not_held' });
  });
});

describe('onServiceCaseCompleted', () => {
  it('counts each held Problem of the case delivered and runs its order invoice', async () => {
    serviceSb = fakeSb((q) => {
      if (q.table === 'delivery_issues') return { data: [issue({ resolution: 'case_closed' })], error: null };
      return { data: q.op === 'select' ? { status: 'DISPATCHED', customer_delivered_date: null } : null, error: null };
    });
    await onServiceCaseCompleted(env, 41);
    const settle = (serviceSb as ReturnType<typeof fakeSb>).queries[0]!;
    expect(settle.filters).toEqual([['eq', 'assr_case_id', 41], ['eq', 'holds_invoice', true], ['is', 'resolution', null]]);
    expect(patchDeliveryOrderStatusHandler).toHaveBeenCalledTimes(1);
    expect(runDeliveryInvoiceBestEffort).toHaveBeenCalledWith(serviceSb, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null });
  });
  it('carries an AI Connector session origin into the status writer, so the delivered WhatsApp is skipped (review 2026-12-15)', async () => {
    serviceSb = fakeSb((q) => {
      if (q.table === 'delivery_issues') return { data: [issue({ resolution: 'case_closed' })], error: null };
      return { data: q.op === 'select' ? { status: 'DISPATCHED', customer_delivered_date: null } : null, error: null };
    });
    await onServiceCaseCompleted(env, 41, 'mcp');
    const c = patchDeliveryOrderStatusHandler.mock.calls[0]![0] as { get: (k: string) => unknown };
    expect(c.get('sessionOrigin')).toBe('mcp');
    patchDeliveryOrderStatusHandler.mockClear();
    const sb = fakeSb((q) => {
      if (q.table === 'delivery_issues') return { data: q.op === 'update' ? issue({ resolution: 'counted' }) : issue(), error: null };
      return { data: q.op === 'select' ? { status: 'DISPATCHED', customer_delivered_date: null } : null, error: null };
    });
    await countProblemDelivered(env, sb, { companyId: 2, id: 'iss-1', byUserId: 7, houzsUser: { id: 7 }, note: null, sessionOrigin: 'mcp' });
    expect((patchDeliveryOrderStatusHandler.mock.calls[0]![0] as { get: (k: string) => unknown }).get('sessionOrigin')).toBe('mcp');
  });
  it('never throws', async () => {
    serviceSb = fakeSb(() => ({ data: null, error: { message: 'down' } }));
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(onServiceCaseCompleted(env, 41)).resolves.toBeUndefined();
    err.mockRestore();
  });
});
