// Owner 2026-12-01, on a 10% lock-promo transfer whose order comes later: 「我要一劳永逸的
// 功能 … 我这边record journal，然后当开订单时，sales man 会key-in 这个amount。我这边verify
// 从定金转」, then 「用订金户口」. Finance records the money as a customer deposit (Dr Bank /
// Cr DEPOSIT), the order's transfer is keyed as usual, and Finance says it came from the
// deposit (acc/customer-deposits): the receipt is booked onto the deposit account, the
// payment is claimed for the deposit's bank movement, and nothing reaches the bank twice.

import { Hono } from 'hono';
import { beforeEach, describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { postSoPayment, type SoPaymentRow } from '../src/acc/payments';
import { customerDepositAccountPut, customerDepositUndo, customerDepositUse, customerDepositsList } from '../src/scm/routes/accounting-customer-deposits';
import { bankLineUndo } from '../src/scm/routes/accounting-bank';
import { unlinkCashVoucher } from '../src/acc/cash-voucher-links';
import { paymentReconciliation } from '../src/acc/payment-reconciled';
import { loadUnmatchedPayments } from '../src/acc/unmatched-payments';

const CO = 2;
const HLB = '310-0020';
const DEPOSIT = '400-0001';
const DEPOSIT_JE = '2990-JE-2610-9500';

const LINE: Row = {
  id: 61, statement_id: 32, company_id: CO, line_no: 61, booked_on: '2026-10-18', amount_sen: 32400,
  state: 'POSTED', kind: 'OTHER', reference: 'Lock promo', description: 'Instant Transfer', posted_je_no: DEPOSIT_JE, note: null,
};
const MATCH: Row = { id: 1, bank_line_id: 61, company_id: CO, je_no: DEPOSIT_JE, amount_sen: 32400, match_reason: 'manual' };

const pay = (id: string, doc: string, sen: number, method = 'transfer'): Row => ({
  id, company_id: CO, so_doc_no: doc, paid_at: '2026-12-01', amount_sen: sen, method, merchant_provider: null,
  online_type: method === 'transfer' ? 'Bank Transfer' : null, approval_code: null, account_sheet: 'office', collected_by: null, created_by: null,
});
const PAYS = [
  pay('t1', '2990-SO-2612-900', 32400),
  pay('t2', '2990-SO-2612-901', 10000),
  pay('c1', '2990-SO-2612-902', 32400, 'cash'),
];

async function harness(extra: Record<string, Row[]> = {}) {
  const sb = fakeSb(
    {
      companies: [{ id: CO, code: '2990', name: "2990's Home" }],
      accounts: [
        ...[HLB, '300-0000', '320-0000', '326-0040', '900-T009'].map((account_code) => ({
          company_id: CO, account_code, account_name: account_code, account_type: 'ASSET', parent_code: null, is_active: true, acc_money: account_code === HLB,
        })),
        ...[[DEPOSIT, null], ['400-0000', null], ['470-0000', null], ['410-0000', null], ['410-0010', '410-0000']].map(([account_code, parent_code]) => ({
          company_id: CO, account_code, account_name: account_code, account_type: 'LIABILITY', parent_code, is_active: true, acc_money: false, special_type: null,
        })),
      ],
      acc_account_roles: [{ company_id: CO, role: 'BANK_DEFAULT', account_code: HLB }],
      acc_company_settings: [], acc_acquirers: [], acc_numbering: [],
      acc_bank_letters: [{ company_id: CO, account_code: HLB, letter: 'H' }],
      acc_bank_statements: [{ id: 32, company_id: CO, account_code: HLB, period_from: '2026-10-01', period_to: '2026-10-31' }],
      acc_bank_statement_lines: [{ ...LINE }],
      acc_bank_statement_matches: [{ ...MATCH }],
      acc_bank_month_locks: [], acc_bank_card_settlements: [], acc_money_at_company: [],
      acc_settlement_batches: [], acc_settlement_rows: [], acc_settlement_matches: [], acc_settlement_receipts: [],
      acc_previous_payment_records: [], sales_invoice_payments: [], sales_invoices: [],
      acc_official_receipts: [{
        id: 1, company_id: CO, or_number: '2990DraftOR-2612-001', status: 'DRAFT', paid_at: '2026-12-01',
        method: 'transfer', payment_source: 'SOPAY', payment_id: 't1', amount_sen: 32400,
      }],
      mfg_sales_orders: PAYS.map((p) => ({ doc_no: p.so_doc_no, company_id: CO, debtor_name: 'Walk-in', customer_id: `cust-${String(p.id)}`, debtor_code: null, phone: null, status: 'CONFIRMED', salesperson_id: null })),
      mfg_sales_order_payments: PAYS.map((p) => ({ ...p })),
      journal_entries: [
        { id: 'je-d', company_id: CO, je_no: DEPOSIT_JE, entry_date: '2026-10-18', source_type: 'MANUAL', source_doc_no: null, narration: 'Lock promo deposit', posted: true, reversed: false },
      ],
      journal_entry_lines: [
        { id: 'l-d-1', journal_entry_id: 'je-d', company_id: CO, line_no: 1, account_code: HLB, debit_sen: 32400, credit_sen: 0 },
        { id: 'l-d-2', journal_entry_id: 'je-d', company_id: CO, line_no: 2, account_code: DEPOSIT, debit_sen: 0, credit_sen: 32400 },
      ],
      v_gl_entries: [],
      ...extra,
    },
    {},
    [
      { table: 'acc_bank_card_settlements', column: 'payment_id', name: 'acc_bank_card_payment_once' },
      { table: 'acc_settlement_matches', column: 'payment_id', name: 'acc_settlement_payment_once' },
    ],
    ['acc_bank_statements', 'acc_bank_statement_lines', 'acc_bank_statement_matches', 'acc_bank_card_settlements', 'acc_settlement_matches', 'acc_settlement_rows'],
  );
  for (const p of PAYS) expect((await postSoPayment(sb, p as unknown as SoPaymentRow)).ok).toBe(true);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { name: 'Finance', permissions_set: ['scm.payment_voucher.post', 'scm.settlement.reconcile', 'scm.accounting.view'] } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    await next();
  });
  app.get('/customer-deposits', customerDepositsList as never);
  app.post('/customer-deposits/use', customerDepositUse as never);
  app.post('/customer-deposits/undo', customerDepositUndo as never);
  app.post('/bank/lines/:id/undo', bankLineUndo as never);
  app.put('/roles/CUSTOMER_DEPOSITS', customerDepositAccountPut as never);
  return { app, sb };
}

/* No database here: the receipt moves take the two-step path, as RECEIPT_REBANK_MODE=two-step does. */
const ENV = { RECEIPT_REBANK_MODE: 'two-step' };
const post = (app: Hono, path: string, body: Record<string, unknown>) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, ENV);
const use = (app: Hono, ids: string[], jeNo = DEPOSIT_JE) => post(app, '/customer-deposits/use', { jeNo, payments: ids.map((id) => ({ source: 'SOPAY', id })) });
type Deposit = { jeNo: string; cashSen: number; linkedSen: number; bankedOn: string | null; bankAccountCode: string; problem: string | null; linked: Array<{ id: string }> };
const deposits = async (app: Hono) => ((await (await app.request('/customer-deposits', {}, ENV)).json()) as { account: string; deposits: Deposit[] });

type Sb = Awaited<ReturnType<typeof harness>>['sb'];
/** The standing entry of a payment's receipt, as [account, debit, credit] lines. */
const receiptOf = (sb: Sb, id: string) => {
  const live = (sb.tables.journal_entries as Row[]).filter((e) => e.source_type === 'SOPAY' && e.source_doc_no === id && !e.reversed);
  expect(live).toHaveLength(1);
  return (sb.tables.journal_entry_lines as Row[]).filter((l) => l.journal_entry_id === live[0]!.id).map((l) => [l.account_code, Number(l.debit_sen), Number(l.credit_sen)]);
};
const waiting = async (sb: Sb) => (await loadUnmatchedPayments(sb, CO, { from: '2026-12-01', to: '2026-12-31', today: '2026-12-02' }));
const waitingIds = async (sb: Sb) => {
  const got = await waiting(sb);
  if (!got.ok) throw new Error(got.reason);
  return got.rows.map((r) => r.paymentId).sort();
};

describe('a customer deposit and the order payment that takes it', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeEach(async () => { h = await harness(); });

  test('lists the deposit on the deposit account, matched to its bank movement', async () => {
    expect(await deposits(h.app)).toEqual({
      account: DEPOSIT,
      deposits: [expect.objectContaining({ jeNo: DEPOSIT_JE, bankAccountCode: HLB, bankedOn: '2026-10-18', cashSen: 32400, linkedSen: 0, linked: [], problem: null })],
    });
  });

  test('taking it: the receipt moves onto the deposit, the payment is claimed and locked, its receipt turns formal, nothing hits the bank twice', async () => {
    const { app, sb } = h;
    expect(receiptOf(sb, 't1')).toEqual([[HLB, 32400, 0], ['300-0000', 0, 32400]]);
    expect(await waitingIds(sb)).toContain('t1');

    const res = await use(app, ['t1']);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, used: [{ id: 't1', amountSen: 32400 }], deposit: { linkedSen: 32400 } });

    expect(receiptOf(sb, 't1')).toEqual([[DEPOSIT, 32400, 0], ['300-0000', 0, 32400]]);
    expect((sb.tables.acc_bank_card_settlements as Row[]).map((r) => [r.bank_line_id, r.payment_id, r.je_no, r.clearing_account_code, r.received_on])).toEqual([
      [61, 't1', DEPOSIT_JE, HLB, '2026-10-18'],
    ]);
    expect((sb.tables.acc_official_receipts as Row[])[0]).toMatchObject({ status: 'FORMAL', channel_account_code: HLB });
    expect(await waitingIds(sb)).not.toContain('t1');
    expect(await paymentReconciliation(sb as never, CO, 't1', 'SOPAY')).toEqual({ ok: true, by: { kind: 'bank', jeNo: DEPOSIT_JE } });
    expect((await deposits(app)).deposits[0]).toMatchObject({ linkedSen: 32400, linked: [{ id: 't1' }] });
  });

  test('refused, nothing moved: more than the deposit holds, a cash payment, a deposit not matched in Bank Recon', async () => {
    const { app, sb } = h;
    const over = await use(app, ['t1', 't2']);
    expect(over.status).toBe(409);
    expect(await over.json()).toMatchObject({ error: 'over_deposit' });

    const cash = await use(app, ['c1']);
    expect(cash.status).toBe(409);
    const said = (await cash.json()) as { error: string; message: string };
    expect(said.error).toBe('not_transfer');
    expect(said.message).toContain('keyed as cash');

    expect(sb.tables.acc_bank_card_settlements).toEqual([]);
    expect(receiptOf(sb, 't1')).toEqual([[HLB, 32400, 0], ['300-0000', 0, 32400]]);

    const unbanked = await harness({ acc_bank_statement_matches: [], acc_bank_statement_lines: [{ ...LINE, state: 'OPEN', posted_je_no: null }] });
    const [d] = (await deposits(unbanked.app)).deposits;
    expect(d!.problem).toMatch(/match it in Bank Recon first/);
    const res = await use(unbanked.app, ['t1']);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'deposit_not_banked' });
  });

  test('undo books the receipt back on its bank and puts the payment back on the list', async () => {
    const { app, sb } = h;
    expect((await use(app, ['t1'])).status).toBe(200);
    const res = await post(app, '/customer-deposits/undo', { jeNo: DEPOSIT_JE });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, undone: 1 });
    expect(receiptOf(sb, 't1')).toEqual([[HLB, 32400, 0], ['300-0000', 0, 32400]]);
    expect(sb.tables.acc_bank_card_settlements).toEqual([]);
    expect(await waitingIds(sb)).toContain('t1');
    expect((await deposits(app)).deposits[0]).toMatchObject({ linkedSen: 0, linked: [] });
  });

  test("Bank Recon may not undo the deposit's match while a payment takes it; it may once that is undone", async () => {
    const { app, sb } = h;
    expect((await use(app, ['t1'])).status).toBe(200);
    const refused = await post(app, '/bank/lines/61/undo', {});
    expect(refused.status).toBe(409);
    expect(JSON.stringify(await refused.json())).toMatch(/took the customer deposit/);
    expect((sb.tables.acc_bank_statement_lines as Row[])[0]).toMatchObject({ state: 'POSTED' });
    expect(sb.tables.acc_bank_card_settlements).toHaveLength(1);

    expect((await post(app, '/customer-deposits/undo', { jeNo: DEPOSIT_JE })).status).toBe(200);
    expect((await post(app, '/bank/lines/61/undo', {})).status).toBe(200);
    expect((sb.tables.acc_bank_statement_lines as Row[])[0]).toMatchObject({ state: 'OPEN' });
  });

  test("a cash voucher's Unlink does not touch a deposit's payments", async () => {
    const { app, sb } = h;
    expect((await use(app, ['t1'])).status).toBe(200);
    expect(await unlinkCashVoucher(sb, CO, DEPOSIT_JE)).toMatchObject({ ok: false, status: 'not_a_voucher' });
    expect(sb.tables.acc_bank_card_settlements).toHaveLength(1);
  });

  /* Owner 2026-12-01: 这个户口我能改吗？400是supplier code. */
  test('the deposit account is his to change: a liability the documents do not keep, and only while the old one holds nothing', async () => {
    const { app, sb } = h;
    const put = (accountCode: string) => app.request('/roles/CUSTOMER_DEPOSITS', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accountCode }),
    }, ENV);
    const said = async (accountCode: string) => {
      const res = await put(accountCode);
      return [res.status, ((await res.json()) as { error?: string }).error ?? 'ok'];
    };
    expect(await said('470-0000')).toEqual([409, 'deposits_held']);
    expect(await said(HLB)).toEqual([409, 'not_a_liability']);
    expect(await said('400-0000')).toEqual([409, 'control_account']);
    expect(await said('410-0000')).toEqual([409, 'parent_account']);
    expect(await said('499-9999')).toEqual([404, 'no_such_account']);
    expect(sb.tables.acc_account_roles).toEqual([{ company_id: CO, role: 'BANK_DEFAULT', account_code: HLB }]);

    expect((await use(app, ['t1'])).status).toBe(200);
    expect(await said('470-0000')).toEqual([200, 'ok']);
    expect((sb.tables.acc_account_roles as Row[]).find((r) => r.role === 'CUSTOMER_DEPOSITS')).toMatchObject({ account_code: '470-0000' });
    expect(await deposits(app)).toEqual({ account: '470-0000', deposits: [] });
  });

  test('needs the right to mark payment records', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('supabase' as never, h.sb as never);
      c.set('companyId' as never, CO as never);
      c.set('houzsUser' as never, { name: 'Clerk', permissions_set: ['scm.accounting.view'] } as never);
      c.set('allowedCompanyIds' as never, [CO] as never);
      await next();
    });
    app.post('/customer-deposits/use', customerDepositUse as never);
    expect((await use(app, ['t1'])).status).toBe(403);
    expect(h.sb.tables.acc_bank_card_settlements).toEqual([]);
  });
});
