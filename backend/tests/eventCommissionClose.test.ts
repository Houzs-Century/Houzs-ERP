/* Event Commission — closing a month (owner 2026-10-26, 关月, Finance). Pinned
   through the handlers over the fake-PostgREST harness:
     • a closed month asked for whole is served as it was closed — the stored
       report, who closed it and when — and nothing is recalculated;
     • months close in order, once each has ended, and once only;
     • only the latest closed month reopens, and the reopening is recorded.
   The rules that turn a closed month into the next month's adjustments are the
   lib's (scm/lib/event-commission.test.ts, "closing a month").
   Finance's two buttons (owner 2026-11-12): marking an order "not counted" or
   "next month", and taking the mark away — each written to the order's History.
   「这次改价不算」 (the same day): marking an order's price change of one month
   not counted, and the report read through the handler leaving it out.
   「不算」 on a closed month's adjustment (owner 2026-12-11): the row left out,
   carried at the close as settled, and owed again after Undo. */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/* The live report's rate card and event-page figures come from Hyperdrive; the
   test supplies them (AKEMI 14%). */
vi.mock('../src/services/eventPnlBatch', () => ({ pnlForProjects: async () => new Map() }));
vi.mock('../src/services/eventPnlInputs', () => ({ loadCostRates: async () => new Map([['AKEMI', { commission_normal_pct: 14 }]]) }));

import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import {
  addCommissionLineHandler, closeCommissionMonthHandler, eventCommissionHandler, markCommissionOrderHandler, removeCommissionLineHandler,
  reopenCommissionMonthHandler, unmarkCommissionOrderHandler,
} from '../src/scm/routes/acc-event-commission';

const CO = 1;
const FROZEN = { basis: 'fair', from: '2026-09-01', to: '2026-09-30', fairs: [], adjustments: [], earlierOrders: [], changedOrders: [], monthAdjustments: [], totals: { payableSen: 2_346_718_00, adjustmentsSen: 0, monthAdjustmentsSen: 0, totalSen: 2_346_718_00 } };
const closed = (month: string, o: Partial<Row> = {}): Row => ({
  id: `close-${month}`, company_id: CO, month: `${month}-01`, closed_at: '2026-10-26T09:00:00Z', closed_by: 'Finance',
  paid: { fair: {}, so_date: {} }, carried: { fair: [], so_date: [] },
  report_fair: { ...FROZEN, from: `${month}-01` }, report_so_date: { ...FROZEN, basis: 'so_date', from: `${month}-01` }, ...o,
});
type Res = { body: Record<string, any>; status: number };
const ctx = (sb: unknown, { query = {}, body = {} }: { query?: Record<string, string>; body?: unknown } = {}) => ({
  env: {},
  req: { query: (k: string) => query[k], json: async () => body, path: '/api/scm/acc-events/commission' },
  get: (k: string) => (k === 'companyId' ? CO : k === 'supabase' ? sb : k === 'houzsUser' ? { id: 7, name: 'Finance Chew', email: 'f@houzs' } : undefined),
  json: (b: Record<string, any>, status = 200): Res => ({ body: b, status }),
});
const run = async (h: (c: any) => Promise<unknown>, c: unknown) => (await h(c)) as unknown as Res;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-26T04:00:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('a closed month is served as it was closed', () => {
  test('the stored report, who closed it and when; the closed months and the first open one', async () => {
    const sb = fakeSb({ event_commission_closes: [closed('2026-09')], entity_audit_log: [] });
    const res = await run(eventCommissionHandler, ctx(sb, { query: { from: '2026-09-01', to: '2026-09-30' } }));
    expect(res.status).toBe(200);
    expect(res.body.totals.totalSen).toBe(2_346_718_00);
    expect(res.body.closed).toEqual({ month: '2026-09', closedAt: '2026-10-26T09:00:00Z', closedBy: 'Finance' });
    expect(res.body.closes).toEqual({ months: ['2026-09'], openFrom: '2026-10' });
    const bySo = await run(eventCommissionHandler, ctx(sb, { query: { from: '2026-09-01', to: '2026-09-30', basis: 'so_date' } }));
    expect(bySo.body.basis).toBe('so_date');
  });

  test("another company's close is not this company's", async () => {
    const sb = fakeSb({ event_commission_closes: [closed('2026-09', { company_id: 2 })], entity_audit_log: [] });
    const res = await run(closeCommissionMonthHandler, ctx(sb, { body: { month: '2026-11' } }));
    expect(res.body.error).toBe('not_ended'); // no close of its own: November is next in line, and it has not ended
  });
});

describe('months close in order, once each has ended, once only', () => {
  const sb = () => fakeSb({ event_commission_closes: [closed('2026-09')], entity_audit_log: [] });
  test.each([
    ['2026-13', 400, 'bad_month'],
    ['2026-09', 409, 'already_closed'],
    ['2026-11', 409, 'out_of_order'],
    ['2026-10', 409, 'not_ended'],
  ])('%s → %s %s', async (month, status, error) => {
    const res = await run(closeCommissionMonthHandler, ctx(sb(), { body: { month } }));
    expect([res.status, res.body.error]).toEqual([status, error]);
  });

  test('the refusals name the month to close first', async () => {
    const res = await run(closeCommissionMonthHandler, ctx(sb(), { body: { month: '2026-11' } }));
    expect(res.body.message).toBe('Months close in order — close 2026/10 first.');
  });
});

describe('only the latest closed month reopens', () => {
  test('an earlier one is refused; the latest goes, and the reopening is recorded', async () => {
    const tables = { event_commission_closes: [closed('2026-09'), closed('2026-10')], entity_audit_log: [] as Row[] };
    const sb = fakeSb(tables);
    const early = await run(reopenCommissionMonthHandler, ctx(sb, { body: { month: '2026-09' } }));
    expect([early.status, early.body.error, early.body.message]).toEqual([409, 'not_latest', 'Only the latest closed month can be reopened — 2026/10.']);
    const res = await run(reopenCommissionMonthHandler, ctx(sb, { body: { month: '2026-10' } }));
    expect(res.body).toMatchObject({ ok: true });
    expect(res.body.closes).toEqual({ months: ['2026-09'], openFrom: '2026-10' });
    expect((sb as any).tables.event_commission_closes.map((r: Row) => r.month)).toEqual(['2026-09-01']);
    expect((sb as any).tables.entity_audit_log).toEqual([expect.objectContaining({
      entity_type: 'COMMISSION_MONTH', entity_id: '1:2026-10', action: 'REVERSE', actor_name_snapshot: 'Finance Chew',
    })]);
  });

  test('nothing closed, nothing to reopen', async () => {
    const res = await run(reopenCommissionMonthHandler, ctx(fakeSb({ event_commission_closes: [], entity_audit_log: [] }), { body: { month: '2026-09' } }));
    expect([res.status, res.body.error]).toEqual([409, 'nothing_closed']);
  });
});

describe("Finance's two buttons — 这张单不要算 / 这个算下个月 (owner 2026-11-12)", () => {
  const MARK_ID = '3f0c1d7e-2b1a-4c5d-9e8f-0a1b2c3d4e5f';
  const tables = (marks: Row[] = []) => ({
    event_commission_closes: [closed('2026-09')],
    event_commission_marks: marks,
    mfg_sales_orders: [{ doc_no: 'HC-SO-2610-001', company_id: CO }, { doc_no: 'HC-SO-2610-099', company_id: 2 }],
    mfg_so_audit_log: [] as Row[],
    entity_audit_log: [] as Row[],
  });
  const excludeOnce = [{ table: 'event_commission_marks', column: 'so_doc_no', covers: (r: Row) => r.kind === 'exclude', name: 'event_commission_marks_exclude_uq' }];

  test("「这张单不要算」: the mark keeps who and why, the order's History says so, and twice is refused", async () => {
    const t = tables();
    const sb = fakeSb(t, {}, excludeOnce);
    const res = await run(markCommissionOrderHandler, ctx(sb, { body: { docNo: 'hc-so-2610-001', kind: 'exclude', reason: 'checking the price' } }));
    expect(res.status).toBe(200);
    expect(res.body.mark).toMatchObject({ docNo: 'HC-SO-2610-001', kind: 'exclude', month: null, reason: 'checking the price', markedBy: 'Finance Chew' });
    expect(t.mfg_so_audit_log).toEqual([expect.objectContaining({
      so_doc_no: 'HC-SO-2610-001', action: 'COMMISSION_MARK', actor_name_snapshot: 'Finance Chew', note: 'checking the price',
      field_changes: [{ field: 'eventCommission', from: 'Counted', to: 'Not counted' }],
    })]);
    const again = await run(markCommissionOrderHandler, ctx(sb, { body: { docNo: 'HC-SO-2610-001', kind: 'exclude' } }));
    expect([again.status, again.body.error]).toEqual([409, 'already_marked']);
  });

  test('「这个算下个月」 moves an open month only; a closed month is refused', async () => {
    const closedMonth = await run(markCommissionOrderHandler, ctx(fakeSb(tables()), { body: { docNo: 'HC-SO-2610-001', kind: 'defer', month: '2026-09' } }));
    expect([closedMonth.status, closedMonth.body.error, closedMonth.body.message])
      .toEqual([409, 'month_closed', "2026/09 is closed — only an open month's commission can move to the next month."]);
    const t = tables();
    const ok = await run(markCommissionOrderHandler, ctx(fakeSb(t), { body: { docNo: 'HC-SO-2610-001', kind: 'defer', month: '2026-10' } }));
    expect(ok.body.mark).toMatchObject({ kind: 'defer', month: '2026-10' });
    expect(t.mfg_so_audit_log[0]).toMatchObject({ field_changes: [{ field: 'eventCommission', from: 'Counted', to: 'Counted in 2026/11, not 2026/10' }] });
  });

  test.each([
    [{ docNo: '', kind: 'exclude' }, 400, 'bad_doc_no'],
    [{ docNo: 'HC-SO-2610-001', kind: 'maybe' }, 400, 'bad_kind'],
    [{ docNo: 'HC-SO-2610-001', kind: 'defer' }, 400, 'bad_month'],
    [{ docNo: 'HC-SO-2610-099', kind: 'exclude' }, 404, 'not_found'],
  ])('%j → %s %s', async (body, status, error) => {
    const res = await run(markCommissionOrderHandler, ctx(fakeSb(tables()), { body }));
    expect([res.status, res.body.error]).toEqual([status, error]);
  });

  test('Undo takes the mark away and says so in the History; a mark already gone is a 404', async () => {
    const t = tables([{
      id: MARK_ID, company_id: CO, so_doc_no: 'HC-SO-2610-001', kind: 'defer', month: '2026-10-01', reason: null, marked_by: 'Finance', marked_at: '2026-11-12T03:00:00Z',
    }]);
    const sb = fakeSb(t);
    const res = await run(unmarkCommissionOrderHandler, ctx(sb, { body: { id: MARK_ID } }));
    expect(res.body).toMatchObject({ ok: true, mark: { docNo: 'HC-SO-2610-001', kind: 'defer', month: '2026-10' } });
    expect((sb as any).tables.event_commission_marks).toEqual([]);
    expect(t.mfg_so_audit_log).toEqual([expect.objectContaining({
      action: 'COMMISSION_UNMARK', field_changes: [{ field: 'eventCommission', from: 'Counted in 2026/11, not 2026/10', to: 'Counted' }],
    })]);
    const gone = await run(unmarkCommissionOrderHandler, ctx(sb, { body: { id: MARK_ID } }));
    expect([gone.status, gone.body.error]).toEqual([404, 'not_found']);
    const bad = await run(unmarkCommissionOrderHandler, ctx(sb, { body: { id: 'row-1' } }));
    expect([bad.status, bad.body.error]).toEqual([400, 'bad_id']);
  });
});

describe('「这次改价不算」 — a price change left out, the order still counted (owner 2026-11-12)', () => {
  const MARK_ID = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const changeMark: Row = {
    id: MARK_ID, company_id: CO, so_doc_no: 'HC-SO-2610-001', kind: 'exclude_change', month: '2026-10-01', reason: 'typing fix', marked_by: 'Finance', marked_at: '2026-11-12T03:00:00Z',
  };
  /* One October order at an AKEMI fair: goods 1,000.00, upsold + 200.00 on 20 October, 500.00 paid. */
  const tables = (marks: Row[] = [], closes: Row[] = []) => ({
    event_commission_closes: closes,
    event_commission_marks: marks,
    mfg_sales_orders: [{
      doc_no: 'HC-SO-2610-001', company_id: CO, project_id: 1, salesperson_id: null, debtor_name: 'Tan', status: 'CONFIRMED', on_hold: false,
      mattress_sofa_sen: 1_200_00, bedframe_sen: 0, accessories_sen: 0, others_sen: 0, local_total_sen: 1_300_00, total_revenue_sen: 1_300_00,
      created_at: '2026-10-02T03:00:00Z', so_date: '2026-10-02', customer_so_no: 'HC11617',
    }],
    mfg_sales_order_payments: [{ so_doc_no: 'HC-SO-2610-001', company_id: CO, paid_at: '2026-10-02', amount_sen: 500_00 }],
    so_total_changes: [{
      so_doc_no: 'HC-SO-2610-001', company_id: CO, changed_at: '2026-10-20T04:00:00Z', before_goods_sen: 1_000_00, after_goods_sen: 1_200_00,
      before_total_sen: 1_100_00, after_total_sen: 1_300_00, source: 'edit', changed_by: 'Ethan',
    }],
    mfg_so_status_changes: [] as Row[],
    staff: [] as Row[],
    mfg_so_audit_log: [] as Row[],
    entity_audit_log: [] as Row[],
  });
  const FAIR = { id: 1, name: 'KL [AKEMI] BIGHOME @ MID VALLEY', brand: 'AKEMI', start_date: '2026-10-02', end_date: '2026-10-05', archived_at: null, status: 'active', total_sales: null, organizer: 'BIGHOME', venue: 'MID VALLEY', state: 'Kuala Lumpur' };
  const report = (sb: unknown) => run(eventCommissionHandler, {
    ...ctx(sb, { query: { from: '2026-10-01', to: '2026-10-31', basis: 'so_date' } }),
    env: { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [FAIR] }) }) }) } },
  });
  const changeOnce = [{ table: 'event_commission_marks', column: 'so_doc_no', covers: (r: Row) => r.kind === 'exclude_change', name: 'event_commission_marks_change_uq' }];

  test('the mark names the month whose price change is left out; a closed month and a second time are refused', async () => {
    const noMonth = await run(markCommissionOrderHandler, ctx(fakeSb(tables()), { body: { docNo: 'HC-SO-2610-001', kind: 'exclude_change' } }));
    expect([noMonth.status, noMonth.body.error]).toEqual([400, 'bad_month']);
    const closedMonth = await run(markCommissionOrderHandler, ctx(fakeSb(tables([], [closed('2026-09')])), { body: { docNo: 'HC-SO-2610-001', kind: 'exclude_change', month: '2026-09' } }));
    expect([closedMonth.status, closedMonth.body.error, closedMonth.body.message])
      .toEqual([409, 'month_closed', "2026/09 is closed — only an open month's price change can be left out."]);

    const t = tables();
    const sb = fakeSb(t, {}, changeOnce);
    const ok = await run(markCommissionOrderHandler, ctx(sb, { body: { docNo: 'HC-SO-2610-001', kind: 'exclude_change', month: '2026-10', reason: 'typing fix' } }));
    expect(ok.body.mark).toMatchObject({ docNo: 'HC-SO-2610-001', kind: 'exclude_change', month: '2026-10', reason: 'typing fix', markedBy: 'Finance Chew' });
    expect(t.event_commission_marks).toMatchObject([{ so_doc_no: 'HC-SO-2610-001', kind: 'exclude_change', month: '2026-10-01' }]);
    expect(t.mfg_so_audit_log).toEqual([expect.objectContaining({
      so_doc_no: 'HC-SO-2610-001', action: 'COMMISSION_MARK', note: 'typing fix',
      field_changes: [{ field: 'eventCommission', from: 'Counted', to: 'Price change of 2026/10 not counted' }],
    })]);
    const again = await run(markCommissionOrderHandler, ctx(sb, { body: { docNo: 'HC-SO-2610-001', kind: 'exclude_change', month: '2026-10' } }));
    expect([again.status, again.body.error]).toEqual([409, 'already_marked']);
  });

  test('the report leaves the change out — the order earns on its goods less it — and Undo counts it again', async () => {
    const counted = await report(fakeSb(tables()));
    expect(counted.status).toBe(200);
    expect(counted.body.fairs[0].sos[0]).toMatchObject({ docNo: 'HC-SO-2610-001', goodsSen: 1_200_00, commissionSen: 168_00 });
    expect(counted.body.changedOrders).toMatchObject([{ amendedSen: 200_00, effectSen: 28_00 }]);

    const t = tables([changeMark]);
    const sb = fakeSb(t);
    const res = await report(sb);
    expect(res.body.fairs[0].sos[0]).toMatchObject({ goodsSen: 1_200_00, commissionSen: 140_00, uncountedSen: 28_00 });
    expect(res.body.changedOrders).toMatchObject([{ amendedSen: 200_00, effectSen: 0, changeMark: { id: MARK_ID, kind: 'exclude_change', month: '2026-10' } }]);
    expect(res.body.marked).toMatchObject([{ docNo: 'HC-SO-2610-001', commissionSen: 28_00, mark: { kind: 'exclude_change' } }]);
    expect(res.body.totals.totalSen).toBe(140_00);

    const undo = await run(unmarkCommissionOrderHandler, ctx(sb, { body: { id: MARK_ID } }));
    expect(undo.body).toMatchObject({ ok: true, mark: { kind: 'exclude_change', month: '2026-10' } });
    expect(t.mfg_so_audit_log).toEqual([expect.objectContaining({
      action: 'COMMISSION_UNMARK', field_changes: [{ field: 'eventCommission', from: 'Price change of 2026/10 not counted', to: 'Counted' }],
    })]);
    expect((await report(sb)).body.totals.totalSen).toBe(168_00);
  });
});

/* Owner 2026-12-11, on Closed months — adjustments: 「我要可以不算」 → 「做」. */
describe("「不算」 on a closed month's adjustment — the order kept at what it was paid (owner 2026-12-11)", () => {
  const MARK_ID = '5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f';
  const keptMark: Row = {
    id: MARK_ID, company_id: CO, so_doc_no: 'HC-SO-2609-001', kind: 'keep_paid', month: null, reason: 'keyed late', marked_by: 'Finance', marked_at: '2026-10-26T03:00:00Z',
  };
  /* One September order at an AKEMI fair: goods 1,000.00, total 1,100.00; 500.00 paid, dated 5 September but keyed after
     September closed having paid it nothing — so October owes it 140.00. */
  const tables = (marks: Row[] = []) => ({
    event_commission_closes: [closed('2026-09')],
    event_commission_marks: marks,
    mfg_sales_orders: [{
      doc_no: 'HC-SO-2609-001', company_id: CO, project_id: 1, salesperson_id: null, debtor_name: 'Tan', status: 'CONFIRMED', on_hold: false,
      mattress_sofa_sen: 1_000_00, bedframe_sen: 0, accessories_sen: 0, others_sen: 0, local_total_sen: 1_100_00, total_revenue_sen: 1_100_00,
      created_at: '2026-09-05T03:00:00Z', so_date: '2026-09-05', customer_so_no: 'HC11600',
    }],
    mfg_sales_order_payments: [{ so_doc_no: 'HC-SO-2609-001', company_id: CO, paid_at: '2026-09-05', amount_sen: 500_00 }],
    so_total_changes: [] as Row[],
    mfg_so_status_changes: [] as Row[],
    staff: [] as Row[],
    mfg_so_audit_log: [] as Row[],
    entity_audit_log: [] as Row[],
  });
  const FAIR = { id: 1, name: 'KL [AKEMI] BIGHOME @ MID VALLEY', brand: 'AKEMI', start_date: '2026-09-04', end_date: '2026-09-07', archived_at: null, status: 'active', total_sales: null, organizer: 'BIGHOME', venue: 'MID VALLEY', state: 'Kuala Lumpur' };
  const env = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [FAIR] }) }) }) } };
  const monthOf = (sb: unknown, from: string, to: string) => run(eventCommissionHandler, { ...ctx(sb, { query: { from, to, basis: 'so_date' } }), env });
  const keepOnce = [{ table: 'event_commission_marks', column: 'so_doc_no', covers: (r: Row) => r.kind === 'keep_paid', name: 'event_commission_marks_keep_paid_uq' }];

  test('the mark needs a reason and names no month; the History says so; twice is refused', async () => {
    const noReason = await run(markCommissionOrderHandler, ctx(fakeSb(tables()), { body: { docNo: 'HC-SO-2609-001', kind: 'keep_paid' } }));
    expect([noReason.status, noReason.body.error]).toEqual([400, 'reason_required']);
    const t = tables();
    const sb = fakeSb(t, {}, keepOnce);
    const ok = await run(markCommissionOrderHandler, ctx(sb, { body: { docNo: 'HC-SO-2609-001', kind: 'keep_paid', month: '2026-09', reason: 'keyed late' } }));
    expect(ok.body.mark).toMatchObject({ docNo: 'HC-SO-2609-001', kind: 'keep_paid', month: null, reason: 'keyed late', markedBy: 'Finance Chew' });
    expect(t.mfg_so_audit_log).toEqual([expect.objectContaining({
      so_doc_no: 'HC-SO-2609-001', action: 'COMMISSION_MARK', note: 'keyed late',
      field_changes: [{ field: 'eventCommission', from: 'Counted', to: "Closed months' adjustments not counted" }],
    })]);
    const again = await run(markCommissionOrderHandler, ctx(sb, { body: { docNo: 'HC-SO-2609-001', kind: 'keep_paid', reason: 'again' } }));
    expect([again.status, again.body.error]).toEqual([409, 'already_marked']);
  });

  test('October leaves the adjustment out; closing October settles it; Undo owes it again in November', async () => {
    const counted = await monthOf(fakeSb(tables()), '2026-10-01', '2026-10-31');
    expect(counted.status).toBe(200);
    expect(counted.body.monthAdjustments).toMatchObject([{ month: '2026-09', docNo: 'HC-SO-2609-001', wasSen: 0, nowSen: 140_00, adjustmentSen: 140_00 }]);
    expect(counted.body.totals.totalSen).toBe(140_00);

    const sb = fakeSb(tables([keptMark]));
    const left = await monthOf(sb, '2026-10-01', '2026-10-31');
    expect(left.body.monthAdjustments).toEqual([]);
    expect(left.body.monthAdjustmentsLeftOut).toMatchObject([{ month: '2026-09', docNo: 'HC-SO-2609-001', adjustmentSen: 140_00, mark: { id: MARK_ID, kind: 'keep_paid' } }]);
    expect(left.body.marked).toMatchObject([{ docNo: 'HC-SO-2609-001', commissionSen: 140_00, mark: { kind: 'keep_paid' } }]);
    expect(left.body.totals).toMatchObject({ monthAdjustmentsSen: 0, totalSen: 0 });

    vi.setSystemTime(new Date('2026-11-02T04:00:00Z'));
    const close = await run(closeCommissionMonthHandler, { ...ctx(sb, { body: { month: '2026-10' } }), env });
    expect(close.body).toMatchObject({ ok: true, month: '2026-10', totals: { so_date: { totalSen: 0 } } });
    const october = (sb as any).tables.event_commission_closes.find((r: Row) => r.month === '2026-10-01');
    expect(october.carried.so_date).toEqual([{ month: '2026-09', docNo: 'HC-SO-2609-001', sen: 140_00, leftOutBy: MARK_ID }]);
    const november = await monthOf(sb, '2026-11-01', '2026-11-30');
    expect(november.body.monthAdjustments).toEqual([]);
    expect(november.body.monthAdjustmentsLeftOut ?? []).toEqual([]);
    expect(november.body.totals.totalSen).toBe(0);

    const undo = await run(unmarkCommissionOrderHandler, ctx(sb, { body: { id: MARK_ID } }));
    expect((sb as any).tables.mfg_so_audit_log).toEqual([expect.objectContaining({
      action: 'COMMISSION_UNMARK', field_changes: [{ field: 'eventCommission', from: "Closed months' adjustments not counted", to: 'Counted' }],
    })]);
    expect(undo.body).toMatchObject({ ok: true, mark: { kind: 'keep_paid' } });
    const owed = await monthOf(sb, '2026-11-01', '2026-11-30');
    expect(owed.body.monthAdjustments).toMatchObject([{ month: '2026-09', docNo: 'HC-SO-2609-001', wasSen: 0, nowSen: 140_00, adjustmentSen: 140_00 }]);
    expect(owed.body.totals.totalSen).toBe(140_00);
  });
});

/* Owner 2026-11-13: 「旧的单upsale？ 应该要算吧」 … 做 — by SO date an old order with
   no fair (opened before October 2026) is read when its price changed in the
   range, and its upsale counts at its brand's rate; one only paid in the range
   stays out (its own amount never earns). */
describe('an old order with no fair — its upsales and drop sales count', () => {
  const order = (doc: string, soDate: string): Row => ({
    doc_no: doc, company_id: CO, project_id: null, salesperson_id: null, debtor_name: 'Lim', status: 'CONFIRMED', on_hold: false,
    mattress_sofa_sen: 12_000_00, bedframe_sen: 0, accessories_sen: 0, others_sen: 0, local_total_sen: 12_000_00, total_revenue_sen: 12_000_00,
    created_at: '2026-08-28T03:00:00Z', so_date: soDate, customer_so_no: null, branding: 'Akemi', vp_brand: null, venue: 'MID VALLEY',
  });
  const tables = () => ({
    event_commission_closes: [] as Row[],
    event_commission_marks: [] as Row[],
    mfg_sales_orders: [order('HC-SO-013238', '2026-08-13'), order('HC-SO-011153', '2026-04-07')],
    mfg_sales_order_payments: [{ so_doc_no: 'HC-SO-011153', company_id: CO, paid_at: '2026-10-05', amount_sen: 5_000_00 }],
    so_total_changes: [{
      so_doc_no: 'HC-SO-013238', company_id: CO, changed_at: '2026-10-10T04:00:00Z', before_goods_sen: 10_000_00, after_goods_sen: 12_000_00,
      before_total_sen: 10_000_00, after_total_sen: 12_000_00, source: 'edit', changed_by: 'Shawn',
    }],
    mfg_so_status_changes: [] as Row[],
    staff: [] as Row[],
  });
  const AKEMI_CARD = { brand: 'AKEMI' };

  test('the changed one is read and its upsale earns, under "No fair" at its brand\'s rate; the one only paid stays out', async () => {
    const res = await run(eventCommissionHandler, {
      ...ctx(fakeSb(tables()), { query: { from: '2026-10-01', to: '2026-10-31', basis: 'so_date' } }),
      env: { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [AKEMI_CARD] }) }) }) } },
    });
    expect(res.status).toBe(200);
    expect(res.body.fairs).toEqual([]);
    expect(res.body.adjustments).toMatchObject([{ docNo: 'HC-SO-013238', fairName: 'No fair', kind: 'upsale', goodsSen: 2_000_00, commissionSen: 280_00 }]);
    expect(res.body.changedOrders).toMatchObject([{ docNo: 'HC-SO-013238', brand: 'AKEMI', venue: 'MID VALLEY', part: 'earlier', effectSen: 280_00, oldOrder: true }]);
    expect(JSON.stringify(res.body)).not.toContain('HC-SO-011153');
    expect(res.body.totals.totalSen).toBe(280_00);
  });

  /* Owner 2026-11-13 (「要扣」): the August order HC-SO-013367, half paid, cancelled
     on 12 October with no price change — his own file took it off, the page did
     not even read it. (Round figures here, not the order's own.) */
  test('one cancelled in the range is read too, though its price never changed, and gives back what it was paid on', async () => {
    const t = tables();
    t.mfg_sales_orders.push({
      ...order('HC-SO-013367', '2026-08-26'), status: 'CANCELLED', mattress_sofa_sen: 10_000_00, local_total_sen: 10_000_00, total_revenue_sen: 10_000_00,
    });
    t.mfg_sales_order_payments.push({ so_doc_no: 'HC-SO-013367', company_id: CO, paid_at: '2026-08-26', amount_sen: 5_000_00 });
    t.mfg_so_status_changes.push({ doc_no: 'HC-SO-013367', to_status: 'CANCELLED', created_at: '2026-10-12T06:41:51Z' });
    const res = await run(eventCommissionHandler, {
      ...ctx(fakeSb(t), { query: { from: '2026-10-01', to: '2026-10-31', basis: 'so_date' } }),
      env: { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [AKEMI_CARD] }) }) }) } },
    });
    expect(res.status).toBe(200);
    expect(res.body.adjustments).toMatchObject([
      { docNo: 'HC-SO-013238', kind: 'upsale', commissionSen: 280_00 },
      { docNo: 'HC-SO-013367', fairName: 'No fair', date: '2026-10-12', kind: 'cancelled', goodsSen: 10_000_00, commissionSen: -1_400_00 },
    ]);
    expect(res.body.earlierOrders.find((o: Row) => o.docNo === 'HC-SO-013367')).toMatchObject({
      brand: 'AKEMI', venue: 'MID VALLEY', status: 'CANCELLED', events: [{ date: '2026-10-12', kind: 'cancelled' }], originalSen: 10_000_00, commissionSen: -1_400_00,
    });
    expect(res.body.fairs).toEqual([]);
    expect(res.body.totals.totalSen).toBe(280_00 - 1_400_00);
    /* By fair it has no fair: not read. */
    const byFair = await run(eventCommissionHandler, {
      ...ctx(fakeSb(t), { query: { from: '2026-10-01', to: '2026-10-31' } }),
      env: { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) } },
    });
    expect(JSON.stringify(byFair.body)).not.toContain('HC-SO-013367');
  });
});

/* Owner 2026-11-13 (「做」): an amount Finance types on an order for an open month,
   for what the system holds no record of — an upsale made before the order came
   into the ERP. Paid in that month at the order's own rate; the order's History
   keeps who and why. */
describe("Finance's own lines — an amount typed on an order for an open month", () => {
  const LINE_ID = '9d2e4f60-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
  const WHY = 'Raised before the order came into the ERP';
  const order = (doc: string, o: Partial<Row> = {}): Row => ({
    doc_no: doc, company_id: CO, project_id: null, salesperson_id: null, debtor_name: 'Lim', status: 'CONFIRMED', on_hold: false,
    mattress_sofa_sen: 7_970_00, bedframe_sen: 0, accessories_sen: 0, others_sen: 0, local_total_sen: 7_970_00, total_revenue_sen: 7_970_00,
    created_at: '2026-08-28T03:00:00Z', so_date: '2026-04-13', customer_so_no: 'REF1001', branding: 'Akemi', vp_brand: null, venue: 'MID VALLEY', ...o,
  });
  const tables = (lines: Row[] = [], closes: Row[] = []) => ({
    event_commission_closes: closes,
    event_commission_marks: [] as Row[],
    event_commission_lines: lines,
    mfg_sales_orders: [
      order('HC-SO-009001'),
      /* One October order at an AKEMI fair: goods 1,000.00, half paid. */
      order('HC-SO-2610-001', { project_id: 1, so_date: '2026-10-02', created_at: '2026-10-02T03:00:00Z', customer_so_no: 'HC11617', mattress_sofa_sen: 1_000_00, local_total_sen: 1_000_00, total_revenue_sen: 1_000_00 }),
      order('HC-SO-2610-099', { company_id: 2 }),
    ],
    mfg_sales_order_payments: [{ so_doc_no: 'HC-SO-2610-001', company_id: CO, paid_at: '2026-10-02', amount_sen: 500_00 }],
    so_total_changes: [] as Row[],
    mfg_so_status_changes: [] as Row[],
    staff: [] as Row[],
    mfg_so_audit_log: [] as Row[],
    entity_audit_log: [] as Row[],
  });
  const FAIR = { id: 1, name: 'KL [AKEMI] BIGHOME @ MID VALLEY', brand: 'AKEMI', start_date: '2026-10-02', end_date: '2026-10-05', archived_at: null, status: 'active', total_sales: null, organizer: 'BIGHOME', venue: 'MID VALLEY', state: 'Kuala Lumpur' };
  const report = (sb: unknown, basis: 'fair' | 'so_date' = 'so_date') => run(eventCommissionHandler, {
    ...ctx(sb, { query: { from: '2026-10-01', to: '2026-10-31', ...(basis === 'so_date' ? { basis } : {}) } }),
    env: { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [FAIR] }) }) }) } },
  });
  const stored = (o: Partial<Row> = {}): Row => ({
    id: LINE_ID, company_id: CO, so_doc_no: 'HC-SO-009001', month: '2026-10-01', goods_sen: 800_00, reason: WHY, added_by: 'Finance', added_at: '2026-10-26T03:00:00Z', ...o,
  });

  test.each([
    [{ docNo: '', month: '2026-10', goodsSen: 800_00, reason: WHY }, 400, 'bad_doc_no'],
    [{ docNo: 'HC-SO-009001', month: '10/2026', goodsSen: 800_00, reason: WHY }, 400, 'bad_month'],
    [{ docNo: 'HC-SO-009001', month: '2026-11', goodsSen: 800_00, reason: WHY }, 400, 'bad_month'], // today is 26 October: November has not begun
    [{ docNo: 'HC-SO-009001', month: '2026-10', goodsSen: 0, reason: WHY }, 400, 'bad_amount'],
    [{ docNo: 'HC-SO-009001', month: '2026-10', goodsSen: 800.5, reason: WHY }, 400, 'bad_amount'],
    [{ docNo: 'HC-SO-009001', month: '2026-10', goodsSen: 'a lot', reason: WHY }, 400, 'bad_amount'],
    [{ docNo: 'HC-SO-009001', month: '2026-10', goodsSen: 800_00, reason: '   ' }, 400, 'reason_required'],
    [{ docNo: 'HC-SO-2610-099', month: '2026-10', goodsSen: 800_00, reason: WHY }, 404, 'order_not_found'],
  ])('%j → %s %s', async (body, status, error) => {
    const t = tables();
    const res = await run(addCommissionLineHandler, ctx(fakeSb(t), { body }));
    expect([res.status, res.body.error]).toEqual([status, error]);
    expect(t.event_commission_lines).toEqual([]);
  });

  test('a closed month takes no line', async () => {
    const t = tables([], [closed('2026-09')]);
    const res = await run(addCommissionLineHandler, ctx(fakeSb(t), { body: { docNo: 'HC-SO-009001', month: '2026-09', goodsSen: 800_00, reason: WHY } }));
    expect([res.status, res.body.error, res.body.message]).toEqual([409, 'month_closed', '2026/09 is closed — add the line to an open month.']);
    expect(t.event_commission_lines).toEqual([]);
  });

  test("added: it keeps who and why, and the order's History says so", async () => {
    const t = tables();
    const res = await run(addCommissionLineHandler, ctx(fakeSb(t), { body: { docNo: 'hc-so-009001', month: '2026-10', goodsSen: 800_00, reason: `  ${WHY} ` } }));
    expect(res.status).toBe(200);
    expect(res.body.line).toMatchObject({ docNo: 'HC-SO-009001', month: '2026-10', goodsSen: 800_00, reason: WHY, addedBy: 'Finance Chew' });
    expect(t.event_commission_lines).toMatchObject([{ company_id: CO, so_doc_no: 'HC-SO-009001', month: '2026-10-01', goods_sen: 800_00, reason: WHY, added_by: 'Finance Chew' }]);
    expect(t.mfg_so_audit_log).toEqual([expect.objectContaining({
      so_doc_no: 'HC-SO-009001', action: 'COMMISSION_LINE_ADD', actor_name_snapshot: 'Finance Chew', note: WHY,
      field_changes: [{ field: 'eventCommission', from: null, to: 'Finance line for 2026/10: goods +800.00' }],
    })]);
  });

  test("the report pays it in its month at the order's own rate — its fair's brand, or with no fair its own brand's card; by fair only an order on a fair", async () => {
    const lines = [stored(), stored({ id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', so_doc_no: 'HC-SO-2610-001', goods_sen: -100_00, reason: 'Taken back by hand' })];
    const bySo = await report(fakeSb(tables(lines)));
    expect(bySo.status).toBe(200);
    expect(bySo.body.manualLines).toMatchObject([
      { docNo: 'HC-SO-009001', fairName: 'No fair', brand: 'AKEMI', venue: 'MID VALLEY', ref: 'REF1001', ratePct: 14, goodsSen: 800_00, commissionSen: 112_00, line: { id: LINE_ID, month: '2026-10', reason: WHY, addedBy: 'Finance' } },
      { docNo: 'HC-SO-2610-001', fairName: 'KL [AKEMI] BIGHOME @ MID VALLEY', brand: 'AKEMI', ratePct: 14, goodsSen: -100_00, commissionSen: -14_00 },
    ]);
    expect(bySo.body.totals).toMatchObject({ payableSen: 140_00, manualSen: 98_00, totalSen: 238_00 });
    const byFair = await report(fakeSb(tables(lines)), 'fair');
    expect(byFair.body.manualLines.map((m: Row) => m.docNo)).toEqual(['HC-SO-2610-001']);
    expect(byFair.body.totals).toMatchObject({ payableSen: 140_00, manualSen: -14_00, totalSen: 126_00 });
    /* No line: the report carries neither the list nor the figure. */
    const none = await report(fakeSb(tables()));
    expect([none.body.manualLines, none.body.totals.manualSen, none.body.totals.totalSen]).toEqual([undefined, undefined, 140_00]);
    /* A line of another month is not this month's. */
    const other = await report(fakeSb(tables([stored({ month: '2026-09-01' })])));
    expect(other.body.manualLines).toBeUndefined();
  });

  test("taken away while its month is open, and the History says so; a closed month's line stays; one already gone is a 404", async () => {
    const t = tables([stored()]);
    const sb = fakeSb(t);
    const res = await run(removeCommissionLineHandler, ctx(sb, { body: { id: LINE_ID } }));
    expect(res.body).toMatchObject({ ok: true, line: { docNo: 'HC-SO-009001', month: '2026-10', goodsSen: 800_00 } });
    expect((sb as any).tables.event_commission_lines).toEqual([]);
    expect(t.mfg_so_audit_log).toEqual([expect.objectContaining({
      so_doc_no: 'HC-SO-009001', action: 'COMMISSION_LINE_REMOVE', note: WHY,
      field_changes: [{ field: 'eventCommission', from: 'Finance line for 2026/10: goods +800.00', to: null }],
    })]);
    const gone = await run(removeCommissionLineHandler, ctx(sb, { body: { id: LINE_ID } }));
    expect([gone.status, gone.body.error]).toEqual([404, 'not_found']);
    const bad = await run(removeCommissionLineHandler, ctx(sb, { body: { id: 'row-1' } }));
    expect([bad.status, bad.body.error]).toEqual([400, 'bad_id']);

    const kept = tables([stored({ month: '2026-09-01' })], [closed('2026-09')]);
    const refused = await run(removeCommissionLineHandler, ctx(fakeSb(kept), { body: { id: LINE_ID } }));
    expect([refused.status, refused.body.error, refused.body.message]).toEqual([409, 'month_closed', '2026/09 is closed — its lines stay as they were paid.']);
    expect(kept.event_commission_lines).toHaveLength(1);
    /* Another company's line is not this company's to take away. */
    const theirs = await run(removeCommissionLineHandler, ctx(fakeSb(tables([stored({ company_id: 2 })])), { body: { id: LINE_ID } }));
    expect([theirs.status, theirs.body.error]).toEqual([404, 'not_found']);
  });
});
