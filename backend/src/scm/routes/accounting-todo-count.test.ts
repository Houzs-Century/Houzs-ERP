import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeSb, type Row } from '../lib/fake-postgrest';
import { raiseJobs, type TodoViewer } from '../../acc/finance-todo';
import { financeTodoCountHandler, readFinanceTodoFacts } from './accounting-todo';

const CO = 2;
const TODAY = '2026-12-16';
const VIEWER: TodoViewer = {
  id: 7, name: 'Ah Mei', finance: true, checker: true, approver: false, checkerNames: [], approverNames: [],
  refundApprover: false, refundApproverNames: [],
};

const times = <T,>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));

function books(): Record<string, Row[]> {
  return {
    acc_acquirers: [
      { code: 'AEON', display_name: 'AEON', has_unique_ref: true, so_names: ['Pinelabs'], company_id: CO, is_active: true },
      { code: 'MBB', display_name: 'MBB', has_unique_ref: true, so_names: [], company_id: CO, is_active: true },
      { code: 'PBB', display_name: 'PBB', has_unique_ref: false, so_names: ['Public'], company_id: CO, is_active: true },
      { code: 'OLD', display_name: 'OLD', has_unique_ref: true, so_names: [], company_id: CO, is_active: false },
    ],
    acc_settlement_batches: [
      ...times(60, (i) => ({ id: i + 1, company_id: CO, acquirer_code: 'AEON', period_from: '2026-01-01', period_to: `2026-0${(i % 9) + 1}-28`, created_at: '2026-10-01T02:00:00Z' })),
      { id: 101, company_id: CO, acquirer_code: 'AEON', period_from: '2026-12-01', period_to: '2026-12-10', created_at: '2026-12-11T02:00:00Z' },
      { id: 102, company_id: CO, acquirer_code: 'MBB', period_from: '2026-10-01', period_to: '2026-11-01', created_at: '2026-11-02T02:00:00Z' },
      { id: 103, company_id: CO, acquirer_code: 'PBB', period_from: '2026-12-01', period_to: '2026-12-15', created_at: '2026-12-16T01:00:00Z' },
    ],
    mfg_sales_order_payments: [
      { id: 1, company_id: CO, method: 'merchant', merchant_provider: 'pinelabs ', paid_at: '2026-12-12' },
      { id: 2, company_id: CO, method: 'installment', merchant_provider: 'MBB', paid_at: '2026-12-01' },
      { id: 3, company_id: CO, method: 'merchant', merchant_provider: 'Public', paid_at: '2026-12-14' },
      ...times(80, (i) => ({ id: 10 + i, company_id: CO, method: 'merchant', merchant_provider: 'Public', paid_at: '2026-12-15' })),
      { id: 200, company_id: CO, method: 'cash', merchant_provider: 'MBB', paid_at: '2026-12-02' },
    ],
    sales_invoice_payments: [
      { id: 1, company_id: CO, method: 'merchant', merchant_provider: 'AEON', paid_at: '2026-12-10' },
    ],
    acc_settlement_rows: [
      ...times(30, (i) => ({ id: i + 1, company_id: CO, batch_id: 101, acquirer_code: 'AEON', bucket: 'MATCHED', match_reason: 'ref', gross_sen: 10_000, txn_date: '2026-12-05', confirmed_at: null })),
      ...times(5, (i) => ({ id: 40 + i, company_id: CO, batch_id: 101, acquirer_code: 'AEON', bucket: 'NEEDS_CONFIRM', match_reason: null, gross_sen: 5_000, txn_date: '2026-12-06', confirmed_at: null })),
      ...times(10, (i) => ({ id: 50 + i, company_id: CO, batch_id: 102, acquirer_code: 'MBB', bucket: 'UNMATCHED', match_reason: null, gross_sen: 7_000, txn_date: '2026-10-20', confirmed_at: null })),
      ...times(3, (i) => ({ id: 70 + i, company_id: CO, batch_id: 103, acquirer_code: 'PBB', bucket: 'IGNORED', match_reason: null, gross_sen: 1_000, txn_date: '2026-12-10', confirmed_at: null })),
      ...times(4, (i) => ({ id: 80 + i, company_id: CO, batch_id: 9, acquirer_code: 'OLD', bucket: 'MATCHED', match_reason: 'ref', gross_sen: 1_000, txn_date: '2026-06-10', confirmed_at: null })),
      ...times(20, (i) => ({ id: 90 + i, company_id: CO, batch_id: 103, acquirer_code: 'PBB', bucket: 'MATCHED', match_reason: 'ref', gross_sen: 1_000, txn_date: '2026-12-10', confirmed_at: '2026-12-16T01:00:00Z' })),
    ],
    acc_bank_statement_config: [
      { company_id: CO, account_code: '310-100', bank_code: 'MBB', created_at: '2026-01-01T00:00:00Z', is_active: true },
      { company_id: CO, account_code: '310-200', bank_code: 'HLB', created_at: '2026-01-01T00:00:00Z', is_active: true },
    ],
    accounts: [
      { company_id: CO, account_code: '310-100', account_name: 'Maybank current' },
      { company_id: CO, account_code: '310-200', account_name: 'Hong Leong current' },
    ],
    acc_bank_statements: [
      ...times(40, (i) => ({ id: i + 1, company_id: CO, account_code: '310-100', period_from: '2026-01-01', period_to: `2026-0${(i % 9) + 1}-28`, created_at: '2026-10-01T00:00:00Z' })),
      { id: 201, company_id: CO, account_code: '310-100', period_from: '2026-12-01', period_to: '2026-12-15', created_at: '2026-12-16T00:00:00Z' },
      { id: 202, company_id: CO, account_code: '310-200', period_from: '2026-11-01', period_to: '2026-12-01', created_at: '2026-12-02T00:00:00Z' },
    ],
    acc_bank_statement_lines: [
      ...times(20, (i) => ({ id: i + 1, company_id: CO, statement_id: 201, amount_sen: 1_000 + i, booked_on: '2026-12-03', state: 'OPEN' })),
      ...times(5, (i) => ({ id: 30 + i, company_id: CO, statement_id: 202, amount_sen: -500, booked_on: '2026-11-20', state: 'OPEN' })),
      ...times(9, (i) => ({ id: 40 + i, company_id: CO, statement_id: 201, amount_sen: 100, booked_on: '2026-12-04', state: 'POSTED' })),
    ],
    acc_bank_month_locks: [
      { company_id: CO, account_code: '310-200', period_month: '2026-11-01', locked_at: '2026-12-02T00:00:00Z', released_at: null },
    ],
    acc_payment_requests: [
      { id: 'r1', company_id: CO, request_no: 'PRQ-1', payee_name: 'Kian', amount_sen: 35_000, status: 'SUBMITTED', created_at: '2026-12-10T01:00:00Z', ap_invoice_id: null, pv_id: null, refund_source_doc_no: null, refund_approved_at: null },
      { id: 'r2', company_id: CO, request_no: 'PRQ-2', payee_name: 'Walk-in', amount_sen: 9_000, status: 'VOUCHERED', created_at: '2026-12-11T01:00:00Z', ap_invoice_id: null, pv_id: 'pv-x', refund_source_doc_no: 'SO-9', refund_approved_at: null },
      ...times(40, (i) => ({ id: `old-${i}`, company_id: CO, request_no: `PRQ-${100 + i}`, payee_name: 'Supplier', amount_sen: 1_000, status: 'VOUCHERED', created_at: '2026-06-01T01:00:00Z', ap_invoice_id: `ap-${i}`, pv_id: null, refund_source_doc_no: null, refund_approved_at: null })),
    ],
    ap_invoices: times(40, (i) => ({ id: `ap-${i}`, company_id: CO, status: 'POSTED' })),
    payment_vouchers: [
      { id: 'pv-x', company_id: CO, status: 'CANCELLED', approved_at: null, submitted_at: null },
      { id: 'pv-1', company_id: CO, status: 'DRAFT', payee_name: 'Lim', total_sen: 20_000, exchange_rate: 1, submitted_at: '2026-12-15T02:00:00Z', submitted_by: 'Ah Mei', checked_at: null, checked_by: null, approved_at: null },
    ],
    acc_official_receipts: times(50, (i) => ({ id: i + 1, company_id: CO, amount_sen: 100_000, paid_at: '2026-12-01', status: 'DRAFT', method: 'transfer' })),
  };
}

function metered(tables: Record<string, Row[]>) {
  const sb = fakeSb(tables);
  const rows: Record<string, number> = {};
  const from = sb.from;
  sb.from = (table: string) => {
    const b = from(table);
    const then = b.then;
    b.then = (resolve: (v: unknown) => unknown) => then.call(b, (v: { data?: unknown }) => {
      rows[table] = (rows[table] ?? 0) + (Array.isArray(v.data) ? v.data.length : 0);
      return resolve(v);
    });
    return b;
  };
  return { sb, rows };
}

describe('the To do badge count', () => {
  it('counts the jobs on the viewer\'s desk: 2 uploads and 3 merchant jobs, 2 bank jobs, a request, a voucher to check, the transfers', async () => {
    const facts = await readFinanceTodoFacts(metered(books()).sb, CO, TODAY, 'count');
    expect(facts.problems).toEqual([]);
    expect(raiseJobs(facts, VIEWER).mine.map((j) => j.key).sort()).toEqual([
      'bank-decide:310-100', 'bank-missing:310-200',
      'card-choose:AEON', 'card-choose:MBB', 'card-matched:AEON', 'card-missing:AEON', 'card-missing:MBB',
      'pv-check', 'requests', 'transfers',
    ]);
  });

  it('is the number the page counts', async () => {
    const page = await readFinanceTodoFacts(metered(books()).sb, CO, TODAY, 'jobs');
    const count = await readFinanceTodoFacts(metered(books()).sb, CO, TODAY, 'count');
    expect(raiseJobs(count, VIEWER).mine.length).toBe(10);
    expect(raiseJobs(page, VIEWER).mine.length).toBe(10);
    expect(raiseJobs(count, { ...VIEWER, refundApprover: true }).mine.length).toBe(11);
    expect(raiseJobs(page, { ...VIEWER, refundApprover: true }).mine.length).toBe(11);
  });

  it('reads one row per job, not the backlog behind it', async () => {
    const { sb, rows } = metered(books());
    await readFinanceTodoFacts(sb, CO, TODAY, 'count');
    expect(rows).toMatchObject({
      acc_settlement_batches: 2,
      mfg_sales_order_payments: 2,
      acc_settlement_rows: 3,
      acc_bank_statements: 1,
      acc_bank_statement_lines: 1,
      acc_payment_requests: 2,
      acc_official_receipts: 1,
    });
    expect(rows).not.toHaveProperty('ap_invoices');
  });
});

describe('GET /accounting/todo/count', () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(`${TODAY}T04:00:00Z`), toFake: ['Date'] });
    stored.clear();
    vi.stubGlobal('caches', {
      default: {
        match: async (k: string) => (stored.has(k) ? new Response(stored.get(k)) : undefined),
        put: async (k: string, r: Response) => { stored.set(k, await r.text()); },
      },
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  const FINANCE = ['scm.payment_voucher.create', 'scm.payment_voucher.check'];

  async function ask(sb: unknown, query: string, who: { id: number; companyId?: number; permissions?: string[] }): Promise<number> {
    const vars: Record<string, unknown> = {
      supabase: sb,
      companyId: who.companyId ?? CO,
      houzsUser: { id: who.id, name: `User ${who.id}`, permissions: who.permissions ?? FINANCE },
    };
    const res = await financeTodoCountHandler({
      env: { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }), all: async () => ({ results: [] }) }) } },
      req: { url: `https://erp.test/api/scm/accounting/todo/count${query}`, query: (k: string) => new URL(`https://erp.test/${query}`).searchParams.get(k) ?? undefined },
      get: (k: string) => vars[k],
      json: (body: unknown, status = 200) => new Response(JSON.stringify(body), { status }),
    });
    return ((await res.json()) as { count: number }).count;
  }

  it('reads the books once for two viewers polling in the same minute, and still counts each desk', async () => {
    const { sb, rows } = metered(books());
    const first = await ask(sb, '?shared=1', { id: 7 });
    const read = { ...rows };
    const second = await ask(sb, '?shared=1', { id: 8, permissions: [] });
    expect(first).toBe(10);
    expect(second).toBeLessThan(first);
    expect(rows).toEqual(read);
  });

  it('adds the customer payments waiting in this company, for those who may work on them only', async () => {
    const tables = { ...books(), connect_payment_pushes: [
      ...times(3, (i) => ({ id: `p${i}`, company_id: CO, status: 'needs_manual', entered_at: null })),
      { id: 'p9', company_id: 1, status: 'needs_manual', entered_at: null },
      { id: 'p8', company_id: CO, status: 'needs_manual', entered_at: '2026-12-16T01:00:00Z' },
    ] };
    expect(await ask(metered(tables).sb, '', { id: 7, permissions: [...FINANCE, 'scm.connect_payment.close'] })).toBe(13);
    expect(await ask(metered(tables).sb, '', { id: 7 })).toBe(10);
  });

  it('reads live after a save, and the next poll shows that number', async () => {
    const tables = books();
    expect(await ask(metered(tables).sb, '?shared=1', { id: 7 })).toBe(10);
    tables.acc_payment_requests = tables.acc_payment_requests!.filter((r) => r.id !== 'r1');
    expect(await ask(metered(tables).sb, '?shared=1', { id: 7 })).toBe(10);
    expect(await ask(metered(tables).sb, '', { id: 7 })).toBe(9);
    expect(await ask(metered(tables).sb, '?shared=1', { id: 7 })).toBe(9);
  });

  it('a slow poll that began before a save does not bring the old number back', async () => {
    const after = books();
    after.acc_payment_requests = after.acc_payment_requests!.filter((r) => r.id !== 'r1');
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { sb } = metered(books());
    const from = sb.from;
    sb.from = (t: string) => {
      const q = from(t);
      if (t !== 'acc_payment_requests') return q;
      const then = q.then.bind(q);
      q.then = (ok: never, no: never) => gate.then(() => then(ok, no));
      return q;
    };
    const slow = ask(sb, '?shared=1', { id: 8 });
    expect(await ask(metered(after).sb, '', { id: 7 })).toBe(9);
    release();
    expect(await slow).toBe(10);
    expect(await ask(metered(after).sb, '?shared=1', { id: 7 })).toBe(9);
  });

  it('never gives one company another company\'s jobs', async () => {
    expect(await ask(metered(books()).sb, '?shared=1', { id: 7 })).toBe(10);
    expect(await ask(metered({}).sb, '?shared=1', { id: 7, companyId: 9 })).toBe(0);
  });

  it('does not keep a read that partly failed', async () => {
    const { sb } = metered(books());
    const from = sb.from;
    sb.from = (t: string) => { if (t === 'acc_payment_requests') throw new Error('timeout'); return from(t); };
    expect(await ask(sb, '?shared=1', { id: 7 })).toBe(9);
    expect(await ask(metered(books()).sb, '?shared=1', { id: 7 })).toBe(10);
  });
});
