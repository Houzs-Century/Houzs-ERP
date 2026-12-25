/* The trade finance due date on a payment (owner 2026-12-17: 如果我用 Trade Finance
   还 Supplier 的情况下，我需要做 Payment 的时候可以放 Due Date，然后它也会 reflect 在我的
   Daily Bank 那边), pinned on the real router over fake PostgREST:
     • typed on a new voucher it is stored and on the trail; a date that is not a
       day, or one before the voucher's own date, is refused and nothing is saved;
     • PATCH /:id/tf-due sets, changes or clears it at any stage but cancelled,
       an approved voucher included, with from -> to on the trail;
     • only the voucher write key changes it, a refund never carries one, and
       another company's voucher is not found;
     • the interest repaid with it (owner 2026-12-18: 照银行单打; 手续费现在好像
       已经有了，重要的是利息罢了) goes beside the date only: typed on the new
       voucher or with the pencil, zero or more, cleared with the date, kept when
       left out. There is no fee: the bank's charge has its own box.
   Same harness as tests/paymentRequestBill.test.ts. */

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { paymentVouchers } from '../src/scm/routes/payment-vouchers';
import { parseTfDueDate, parseTfInterest } from '../src/scm/routes/payment-vouchers-tf-due';

const CO = 2;
const OTHER = 1;
const PV_KEYS = ['scm.payment_voucher.create', 'scm.payment_voucher.write'];
const FINANCE = { id: 9, name: 'Chew', perms: PV_KEYS };
const VIEWER = { id: 31, name: 'Viewer', perms: ['scm.payment_voucher.create'] };

const acct = (code: string, name: string, type: string, over: Row = {}): Row => ({
  company_id: CO, account_code: code, account_name: name, account_type: type, parent_code: null, is_active: true, special_type: null, acc_money: false, ...over,
});

const noEvents = {
  prepare() {
    return { bind() { return { all: async () => ({ results: [] }), first: async () => null }; } };
  },
};

const voucher = (over: Row): Row => ({
  company_id: CO, pv_number: 'HC-MBPV-2611-909', voucher_date: '2026-11-20', payee_name: 'DIGLANT', supplier_id: null,
  credit_account_code: '310-0100', currency: 'MYR', exchange_rate: 1, purpose: 'SUPPLIER_PAYMENT', notes: null, total_sen: 4_250_000,
  status: 'POSTED', submitted_at: '2026-11-20T01:00:00Z', checked_at: '2026-11-20T02:00:00Z', approved_at: '2026-11-21T03:00:00Z',
  bank_charge_sen: 0, tf_due_date: null, tf_interest_sen: null, updated_at: '2026-11-21T03:00:00Z', ...over,
});

function world() {
  const sb = fakeSb({
    accounts: [
      acct('310-0100', 'CASH AT BANK - MBB', 'ASSET', { acc_money: true }),
      acct('900-0000', 'Operating Expense', 'EXPENSE'),
      acct('900-X001', 'SUNDRY EXPENSE', 'EXPENSE', { parent_code: '900-0000' }),
    ],
    companies: [{ id: OTHER, code: 'HC' }, { id: CO, code: '2990' }],
    acc_account_roles: [],
    payment_vouchers: [
      voucher({ id: 'pv-posted' }),
      voucher({ id: 'pv-cancelled', pv_number: 'HC-MBPV-2611-910', status: 'CANCELLED' }),
      voucher({ id: 'pv-refund', pv_number: 'HC-PV-2611-099', purpose: 'CUSTOMER_REFUND' }),
      voucher({ id: 'pv-other', company_id: OTHER, pv_number: 'ZZ-PV-1' }),
    ],
    payment_voucher_lines: [],
    pv_allocations: [],
    entity_audit_log: [],
    acc_vendor_memory: [],
  });
  sb.rpcHandlers.entity_audit_writable = () => true;
  let n = 0;
  sb.rpcHandlers.next_doc_no_n = () => { n += 1; return n; };
  return sb;
}

function as(sb: ReturnType<typeof world>, who: { id: number; name: string; perms: string[] }) {
  const app = new Hono();
  app.onError((e, c) => c.json({ error: 'thrown', message: String((e as Error).stack ?? e) }, 500));
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
    c.set('houzsUser' as never, { id: who.id, name: who.name, permissions_set: new Set(who.perms) } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('companies' as never, [{ id: CO, code: '2990' }] as never);
    c.set('companyCode' as never, '2990' as never);
    await next();
  });
  app.route('/payment-vouchers', paymentVouchers);
  return async (path: string, method: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, { DB: noEvents });
    return { status: res.status, body: await res.json() as Row };
  };
}

const newVoucher = (over: Row = {}) => ({
  payeeName: 'TENAGA NASIONAL BERHAD', creditAccountCode: '310-0100', voucherDate: '2026-12-08', purpose: 'OTHER',
  lines: [{ debitAccountCode: '900-X001', description: 'Electricity', amountSen: 3_150_000 }], ...over,
});

const row = (sb: ReturnType<typeof world>, id: string) => sb.tables.payment_vouchers!.find((v) => v.id === id)!;
const trail = (sb: ReturnType<typeof world>, id: string) => sb.tables.entity_audit_log!.filter((a) => a.entity_id === id);

describe('a new voucher takes its trade finance due date', () => {
  test('stored and on the trail', async () => {
    const sb = world();
    const r = await as(sb, FINANCE)('/payment-vouchers', 'POST', newVoucher({ tfDueDate: '2027-01-13' }));
    expect(r.status).toBe(201);
    const id = String(r.body.id);
    expect(row(sb, id).tf_due_date).toBe('2027-01-13');
    expect(trail(sb, id)[0]!.field_changes).toEqual(expect.arrayContaining([{ field: 'tfDueDate', from: null, to: '2027-01-13' }]));
  });

  test('none typed, none stored', async () => {
    const sb = world();
    const r = await as(sb, FINANCE)('/payment-vouchers', 'POST', newVoucher());
    expect(r.status).toBe(201);
    expect(row(sb, String(r.body.id)).tf_due_date).toBeNull();
  });

  test('a day before the voucher date, or not a day at all, is refused and nothing is saved', async () => {
    const sb = world();
    const before = await as(sb, FINANCE)('/payment-vouchers', 'POST', newVoucher({ tfDueDate: '2026-12-07' }));
    expect(before.status).toBe(400);
    expect(before.body).toMatchObject({ error: 'tf_due_before_voucher' });
    const junk = await as(sb, FINANCE)('/payment-vouchers', 'POST', newVoucher({ tfDueDate: '2027-02-30' }));
    expect(junk.status).toBe(400);
    expect(junk.body).toMatchObject({ error: 'tf_due_invalid' });
    expect(sb.tables.payment_vouchers).toHaveLength(4);
  });
});

describe('a new voucher takes the interest beside its due date', () => {
  test('stored and on the trail; a fee sent is not a trade finance field and is not written', async () => {
    const sb = world();
    const r = await as(sb, FINANCE)('/payment-vouchers', 'POST', newVoucher({ tfDueDate: '2027-01-13', tfInterestSen: 38_250, tfFeeSen: 5_000 }));
    expect(r.status).toBe(201);
    const id = String(r.body.id);
    expect(row(sb, id)).toMatchObject({ tf_due_date: '2027-01-13', tf_interest_sen: 38_250 });
    expect(row(sb, id)).not.toHaveProperty('tf_fee_sen');
    expect(trail(sb, id)[0]!.field_changes).toEqual(expect.arrayContaining([{ field: 'tfInterestSen', from: null, to: 38_250 }]));
    expect(trail(sb, id)[0]!.field_changes.map((f: { field: string }) => f.field)).not.toContain('tfFeeSen');
  });

  test('without a due date, below zero or part of a sen, refused and nothing is saved', async () => {
    const sb = world();
    const fin = as(sb, FINANCE);
    expect((await fin('/payment-vouchers', 'POST', newVoucher({ tfInterestSen: 38_250 }))).body).toMatchObject({ error: 'tf_interest_without_due' });
    expect((await fin('/payment-vouchers', 'POST', newVoucher({ tfDueDate: '2027-01-13', tfInterestSen: -100 }))).body).toMatchObject({ error: 'tf_interest_invalid' });
    expect((await fin('/payment-vouchers', 'POST', newVoucher({ tfDueDate: '2027-01-13', tfInterestSen: 12.5 }))).body).toMatchObject({ error: 'tf_interest_invalid' });
    expect(sb.tables.payment_vouchers).toHaveLength(4);
  });
});

describe('PATCH /payment-vouchers/:id/tf-due', () => {
  test('an approved voucher takes one, changes it and clears it, each on its trail', async () => {
    const sb = world();
    const fin = as(sb, FINANCE);
    const set = await fin('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: '2026-12-29' });
    expect(set.status).toBe(200);
    expect(row(sb, 'pv-posted')).toMatchObject({ tf_due_date: '2026-12-29', status: 'POSTED' });
    expect((await fin('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: '2027-01-08' })).status).toBe(200);
    expect((await fin('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: null })).status).toBe(200);
    expect(row(sb, 'pv-posted').tf_due_date).toBeNull();
    expect(trail(sb, 'pv-posted').map((a) => a.field_changes)).toEqual([
      [{ field: 'tfDueDate', from: null, to: '2026-12-29' }],
      [{ field: 'tfDueDate', from: '2026-12-29', to: '2027-01-08' }],
      [{ field: 'tfDueDate', from: '2027-01-08', to: null }],
    ]);
  });

  test('the same date again writes nothing', async () => {
    const sb = world();
    row(sb, 'pv-posted').tf_due_date = '2026-12-29';
    const r = await as(sb, FINANCE)('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: '2026-12-29' });
    expect(r.status).toBe(200);
    expect(trail(sb, 'pv-posted')).toEqual([]);
  });

  test('refused without the write key, on a cancelled voucher, on a refund, before the voucher date and without the field', async () => {
    const sb = world();
    expect((await as(sb, VIEWER)('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: '2026-12-29' })).status).toBe(403);
    const fin = as(sb, FINANCE);
    const cancelled = await fin('/payment-vouchers/pv-cancelled/tf-due', 'PATCH', { tfDueDate: '2026-12-29' });
    expect(cancelled.status).toBe(409);
    expect(cancelled.body).toMatchObject({ error: 'cancelled' });
    expect((await fin('/payment-vouchers/pv-refund/tf-due', 'PATCH', { tfDueDate: '2026-12-29' })).body).toMatchObject({ error: 'tf_due_refund' });
    expect((await fin('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: '2026-11-19' })).body).toMatchObject({ error: 'tf_due_before_voucher' });
    expect((await fin('/payment-vouchers/pv-posted/tf-due', 'PATCH', {})).body).toMatchObject({ error: 'tf_due_required' });
    expect(sb.tables.payment_vouchers!.every((v) => v.tf_due_date === null)).toBe(true);
    expect(sb.tables.entity_audit_log).toEqual([]);
  });

  test('the pencil sets the interest with the date, changes it, and clearing the date clears it, each on the trail', async () => {
    const sb = world();
    const fin = as(sb, FINANCE);
    expect((await fin('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: '2026-12-29', tfInterestSen: 38_250 })).status).toBe(200);
    expect(row(sb, 'pv-posted')).toMatchObject({ tf_due_date: '2026-12-29', tf_interest_sen: 38_250 });
    expect((await fin('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: '2026-12-29', tfInterestSen: 41_000, tfFeeSen: 5_000 })).status).toBe(200);
    expect(row(sb, 'pv-posted')).not.toHaveProperty('tf_fee_sen');
    expect((await fin('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: null, tfInterestSen: null })).status).toBe(200);
    expect(row(sb, 'pv-posted')).toMatchObject({ tf_due_date: null, tf_interest_sen: null });
    expect(trail(sb, 'pv-posted').map((a) => a.field_changes)).toEqual([
      [{ field: 'tfDueDate', from: null, to: '2026-12-29' }, { field: 'tfInterestSen', from: null, to: 38_250 }],
      [{ field: 'tfInterestSen', from: 38_250, to: 41_000 }],
      [
        { field: 'tfDueDate', from: '2026-12-29', to: null },
        { field: 'tfInterestSen', from: 41_000, to: null },
      ],
    ]);
  });

  test('interest left out keeps its value; a cleared date clears it even when left out', async () => {
    const sb = world();
    Object.assign(row(sb, 'pv-posted'), { tf_due_date: '2026-12-29', tf_interest_sen: 38_250 });
    const fin = as(sb, FINANCE);
    expect((await fin('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: '2027-01-08' })).status).toBe(200);
    expect(row(sb, 'pv-posted')).toMatchObject({ tf_due_date: '2027-01-08', tf_interest_sen: 38_250 });
    expect((await fin('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: null })).status).toBe(200);
    expect(row(sb, 'pv-posted')).toMatchObject({ tf_due_date: null, tf_interest_sen: null });
  });

  test('interest without a date, or below zero, is refused and nothing changes', async () => {
    const sb = world();
    const fin = as(sb, FINANCE);
    expect((await fin('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: null, tfInterestSen: 38_250 })).body).toMatchObject({ error: 'tf_interest_without_due' });
    expect((await fin('/payment-vouchers/pv-posted/tf-due', 'PATCH', { tfDueDate: '2026-12-29', tfInterestSen: -1 })).body).toMatchObject({ error: 'tf_interest_invalid' });
    expect(row(sb, 'pv-posted')).toMatchObject({ tf_due_date: null, tf_interest_sen: null });
    expect(sb.tables.entity_audit_log).toEqual([]);
  });

  test("another company's voucher is not found and not touched", async () => {
    const sb = world();
    const r = await as(sb, FINANCE)('/payment-vouchers/pv-other/tf-due', 'PATCH', { tfDueDate: '2026-12-29' });
    expect(r.status).toBe(404);
    expect(row(sb, 'pv-other').tf_due_date).toBeNull();
  });
});

describe('parseTfInterest', () => {
  test('empty is not typed, zero is typed, text digits are read; only beside a date', () => {
    expect(parseTfInterest(undefined, '2026-12-29')).toEqual({ ok: true, interestSen: null });
    expect(parseTfInterest('', '2026-12-29')).toEqual({ ok: true, interestSen: null });
    expect(parseTfInterest(0, '2026-12-29')).toEqual({ ok: true, interestSen: 0 });
    expect(parseTfInterest('5000', '2026-12-29')).toEqual({ ok: true, interestSen: 5_000 });
    expect(parseTfInterest(null, null)).toEqual({ ok: true, interestSen: null });
    expect(parseTfInterest(0, null)).toMatchObject({ ok: false, error: 'tf_interest_without_due' });
    expect(parseTfInterest('abc', '2026-12-29')).toMatchObject({ ok: false, error: 'tf_interest_invalid' });
  });
});

describe('parseTfDueDate', () => {
  test('empty clears; the voucher date itself is allowed', () => {
    expect(parseTfDueDate('', 'OTHER', '2026-12-08')).toEqual({ ok: true, date: null });
    expect(parseTfDueDate(null, 'OTHER', '2026-12-08')).toEqual({ ok: true, date: null });
    expect(parseTfDueDate(' 2026-12-08 ', 'SUPPLIER_PAYMENT', '2026-12-08')).toEqual({ ok: true, date: '2026-12-08' });
  });
});
