// Owner 2026-11-30, on one voucher that banked two orders' cash in one deposit:
// 「钱已经进银行为什还会再列表？」, then 「要，做这个功能」. A voucher moving cash to a bank
// (Dr Bank / Cr Cash), matched in Bank Recon to the bank's movement, is told which
// cash payments it banked (acc/cash-voucher-links). Each is claimed for that
// movement, as a credit taking cash in claims it: off the waiting lists, locked
// against edits. Nothing is posted.

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { cashVoucherLink, cashVoucherUnlink, cashVouchersList } from '../src/scm/routes/accounting-cash-vouchers';
import { bankCardPayments } from '../src/scm/routes/accounting-bank-cards';
import { bankLineUndo } from '../src/scm/routes/accounting-bank';
import { paymentReconciliation } from '../src/acc/payment-reconciled';

const CO = 2;
const VOUCHER = '2990-JE-2606-9100';

/* One deposit of RM 1,999 shown by the bank as two lines, RM 1,990 and RM 9. */
const D1: Row = {
  id: 61, statement_id: 32, company_id: CO, line_no: 61, booked_on: '2026-06-17', amount_sen: 199000,
  state: 'POSTED', kind: 'OTHER', reference: null, description: 'CASH DEPOSIT', posted_je_no: VOUCHER, note: null,
};
const D2: Row = { ...D1, id: 62, line_no: 62, amount_sen: 900 };

const cashPay = (id: string, doc: string, sen: number, method = 'cash', debit = '320-0000') => ({
  pay: { id, company_id: CO, so_doc_no: doc, paid_at: '2026-06-10', amount_sen: sen, method, merchant_provider: method === 'cash' ? null : 'HLB', approval_code: method === 'cash' ? null : 'A1', account_sheet: 'Cash', collected_by: null, created_by: null },
  order: { company_id: CO, doc_no: doc, debtor_name: 'Walk-in', status: 'CONFIRMED', salesperson_id: null },
  je: { id: `je-${id}`, company_id: CO, je_no: `2990-JE-2606-${id}`, entry_date: '2026-06-10', source_type: 'SOPAY', source_doc_no: id, posted: true, reversed: false },
  lines: [
    { id: `l-${id}-1`, journal_entry_id: `je-${id}`, company_id: CO, line_no: 1, account_code: debit, debit_sen: sen, credit_sen: 0 },
    { id: `l-${id}-2`, journal_entry_id: `je-${id}`, company_id: CO, line_no: 2, account_code: '300-0000', debit_sen: 0, credit_sen: sen },
  ],
});

const PAYS = [
  cashPay('c1', '2990-SO-2606-900', 123400),
  cashPay('c2', '2990-SO-2606-901', 76500),
  cashPay('c3', '2990-SO-2606-902', 10000),
  cashPay('k1', '2990-SO-2606-903', 3000, 'merchant', '326-0040'),
];

function harness(extra: Record<string, Row[]> = {}) {
  const sb = fakeSb(
    {
      companies: [{ id: CO, code: '2990' }],
      accounts: ['310-0020', '320-0000', '300-0000', '900-T009', '326-0040'].map((account_code) => ({ company_id: CO, account_code, account_name: account_code, parent_code: null, is_active: true })),
      acc_account_roles: [],
      acc_acquirers: [
        { company_id: CO, code: 'HLB', display_name: 'HLB', transit_account_code: '326-0040', fee_account_code: '900-T009', bank_account_code: '310-0020', date_tolerance_days: 3, is_active: true, so_names: [] },
      ],
      acc_bank_statements: [{ id: 32, company_id: CO, account_code: '310-0020', period_from: '2026-06-01', period_to: '2026-06-30' }],
      acc_bank_statement_lines: [{ ...D1 }, { ...D2 }],
      acc_bank_statement_matches: [
        { id: 1, bank_line_id: 61, company_id: CO, je_no: VOUCHER, amount_sen: 199000, match_reason: 'manual' },
        { id: 2, bank_line_id: 62, company_id: CO, je_no: VOUCHER, amount_sen: 900, match_reason: 'manual' },
      ],
      acc_bank_month_locks: [], acc_bank_card_settlements: [],
      acc_settlement_batches: [], acc_settlement_rows: [], acc_settlement_matches: [], acc_settlement_receipts: [],
      acc_previous_payment_records: [], acc_money_at_company: [], acc_official_receipts: [], sales_invoice_payments: [],
      mfg_sales_orders: PAYS.map((p) => p.order),
      mfg_sales_order_payments: PAYS.map((p) => p.pay),
      journal_entries: [
        ...PAYS.map((p) => p.je),
        { id: 'je-v', company_id: CO, je_no: VOUCHER, entry_date: '2026-06-17', source_type: 'PV', source_doc_no: '2990-CPV-2606-900', narration: 'Internal transfer to 310-0020', posted: true, reversed: false },
        /* A cash payment deleted: it takes money off cash, but into no bank. */
        { id: 'je-r', company_id: CO, je_no: '2990-JE-2606-9200', entry_date: '2026-06-20', source_type: 'SOPAY_REVERSAL', source_doc_no: 'gone', posted: true, reversed: false },
      ],
      journal_entry_lines: [
        ...PAYS.flatMap((p) => p.lines),
        { id: 'l-v-1', journal_entry_id: 'je-v', company_id: CO, line_no: 1, account_code: '310-0020', debit_sen: 199900, credit_sen: 0 },
        { id: 'l-v-2', journal_entry_id: 'je-v', company_id: CO, line_no: 2, account_code: '320-0000', debit_sen: 0, credit_sen: 199900 },
        { id: 'l-r-1', journal_entry_id: 'je-r', company_id: CO, line_no: 1, account_code: '300-0000', debit_sen: 5000, credit_sen: 0 },
        { id: 'l-r-2', journal_entry_id: 'je-r', company_id: CO, line_no: 2, account_code: '320-0000', debit_sen: 0, credit_sen: 5000 },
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
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { name: 'Chew', permissions_set: ['scm.payment_voucher.post', 'scm.settlement.reconcile', 'scm.accounting.view'] } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    await next();
  });
  app.get('/cash-vouchers', cashVouchersList as never);
  app.post('/cash-vouchers/link', cashVoucherLink as never);
  app.post('/cash-vouchers/unlink', cashVoucherUnlink as never);
  app.get('/bank/card-payments', bankCardPayments as never);
  app.post('/bank/lines/:id/undo', bankLineUndo as never);
  return { app, sb };
}

const post = (app: Hono, path: string, body: Record<string, unknown>) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const link = (app: Hono, ids: string[], jeNo = VOUCHER) => post(app, '/cash-vouchers/link', { jeNo, payments: ids.map((id) => ({ source: 'SOPAY', id })) });
type Voucher = { jeNo: string; docNo: string; cashSen: number; linkedSen: number; bankedOn: string | null; bankAccountCode: string; problem: string | null; linked: Array<{ id: string; docNo: string }> };
const vouchers = async (app: Hono) => ((await (await app.request('/cash-vouchers')).json()) as { vouchers: Voucher[] }).vouchers;
/** The cash still waiting for a bank credit, as Bank Recon offers it. */
const waiting = async (app: Hono) => ((await (await app.request('/bank/card-payments?from=2026-06-01&to=2026-06-30')).json()) as { payments: Array<{ id: string; kind: string }> })
  .payments.filter((p) => p.kind === 'cash').map((p) => p.id).sort();
const entriesOf = (sb: { tables: Record<string, unknown> }) => (sb.tables.journal_entries as Row[]).length;

describe('a cash voucher and the cash it banked', () => {
  test('lists the voucher matched to its bank, and not a deleted cash payment', async () => {
    const { app } = harness();
    expect(await vouchers(app)).toEqual([expect.objectContaining({
      jeNo: VOUCHER, docNo: '2990-CPV-2606-900', bankAccountCode: '310-0020', bankedOn: '2026-06-17', cashSen: 199900, linkedSen: 0, linked: [], problem: null,
    })]);
  });

  test('linking takes the payments off the waiting list, posts nothing, and locks them to the voucher', async () => {
    const { app, sb } = harness();
    expect(await waiting(app)).toEqual(['c1', 'c2', 'c3']);
    const before = entriesOf(sb);
    const res = await link(app, ['c1', 'c2']);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, voucher: { linkedSen: 199900, linked: [{ id: 'c1' }, { id: 'c2' }] } });
    expect((sb.tables.acc_bank_card_settlements as Row[]).map((r) => [r.bank_line_id, r.payment_id, r.je_no, r.clearing_account_code, r.received_on])).toEqual([
      [61, 'c1', VOUCHER, '320-0000', '2026-06-17'],
      [61, 'c2', VOUCHER, '320-0000', '2026-06-17'],
    ]);
    expect(entriesOf(sb)).toBe(before);
    expect(await waiting(app)).toEqual(['c3']);
    expect(await paymentReconciliation(sb as never, CO, 'c1', 'SOPAY')).toEqual({ ok: true, by: { kind: 'bank', jeNo: VOUCHER } });
  });

  test('a voucher fills up a press at a time, and never past what it banked', async () => {
    const { app, sb } = harness();
    expect((await link(app, ['c1'])).status).toBe(200);
    const over = await link(app, ['c2', 'c3']);
    expect(over.status).toBe(409);
    const body = (await over.json()) as { error: string; message: string };
    expect(body.error).toBe('over_voucher');
    expect(body.message).toContain('linked already');
    expect((sb.tables.acc_bank_card_settlements as Row[]).map((r) => r.payment_id)).toEqual(['c1']);
    expect((await link(app, ['c2'])).status).toBe(200);
    expect((await vouchers(app))[0]).toMatchObject({ linkedSen: 199900 });
  });

  test('refused, nothing written: a card payment, a payment linked already, an entry that is no cash voucher', async () => {
    const { app, sb } = harness();
    const card = await link(app, ['k1']);
    expect(card.status).toBe(409);
    expect(await card.json()).toMatchObject({ error: 'not_cash' });

    const notVoucher = await link(app, ['c1'], '2990-JE-2606-9200');
    expect(notVoucher.status).toBe(404);
    expect(await notVoucher.json()).toMatchObject({ error: 'voucher_not_found' });
    expect(sb.tables.acc_bank_card_settlements).toEqual([]);

    expect((await link(app, ['c1'])).status).toBe(200);
    const twice = await link(app, ['c1']);
    expect(twice.status).toBe(409);
    expect(await twice.json()).toMatchObject({ error: 'payment_already_settled' });
    expect(sb.tables.acc_bank_card_settlements).toHaveLength(1);
  });

  test('a voucher not matched in Bank Recon yet is listed, but takes nothing until it is', async () => {
    const { app, sb } = harness({ acc_bank_statement_matches: [], acc_bank_statement_lines: [{ ...D1, state: 'OPEN', posted_je_no: null }] });
    const [v] = await vouchers(app);
    expect(v).toMatchObject({ jeNo: VOUCHER, bankedOn: null });
    expect(v!.problem).toMatch(/match it in Bank Recon first/);
    const res = await link(app, ['c1']);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'voucher_not_banked' });
    expect(sb.tables.acc_bank_card_settlements).toEqual([]);
  });

  test('a closed bank month does not stand in the way: the link touches no movement', async () => {
    const { app } = harness({
      acc_bank_month_locks: [{
        id: 1, company_id: CO, account_code: '310-0020', period_month: '2026-06-01', locked_by: 'Chew', locked_at: '2026-08-01T09:00:00Z',
        lock_note: null, closing_statement_sen: null, closing_ledger_sen: null, difference_sen: null, statement_count: 1, was_complete: true, released_at: null,
      }],
    });
    expect((await link(app, ['c1', 'c2'])).status).toBe(200);
    expect((await post(app, '/cash-vouchers/unlink', { jeNo: VOUCHER })).status).toBe(200);
  });

  test('unlink puts every payment back; a take-in of Bank Recon itself is not unlinked here', async () => {
    const { app, sb } = harness();
    expect((await link(app, ['c1', 'c2'])).status).toBe(200);
    const res = await post(app, '/cash-vouchers/unlink', { jeNo: VOUCHER });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, undone: 2 });
    expect(sb.tables.acc_bank_card_settlements).toEqual([]);
    expect(await waiting(app)).toEqual(['c1', 'c2', 'c3']);

    (sb.tables.journal_entries as Row[]).push({ id: 'je-s', company_id: CO, je_no: '2990-JE-2611-9300', entry_date: '2026-11-10', source_type: 'SETTLECARD', source_doc_no: 'SETTLECARD-70-1', posted: true, reversed: false });
    const refused = await post(app, '/cash-vouchers/unlink', { jeNo: '2990-JE-2611-9300' });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: 'not_a_voucher' });
  });

  test("undoing the voucher's match in Bank Recon lets its payments go too", async () => {
    const { app, sb } = harness();
    expect((await link(app, ['c1', 'c2'])).status).toBe(200);
    const before = entriesOf(sb);
    const res = await post(app, '/bank/lines/62/undo', {});
    expect(res.status).toBe(200);
    expect((sb.tables.acc_bank_statement_lines as Row[]).map((l) => l.state)).toEqual(['OPEN', 'OPEN']);
    expect(sb.tables.acc_bank_card_settlements).toEqual([]);
    expect(entriesOf(sb)).toBe(before);
    expect(await waiting(app)).toEqual(['c1', 'c2', 'c3']);
  });

  test('a reversed voucher shows only while payments are linked to it, to unlink them', async () => {
    const { app, sb } = harness();
    expect((await link(app, ['c1'])).status).toBe(200);
    (sb.tables.journal_entries as Row[]).find((e) => e.id === 'je-v')!.reversed = true;
    const [v] = await vouchers(app);
    expect(v!.problem).toMatch(/reversed/);
    expect((await link(app, ['c2'])).status).toBe(409);
    expect((await post(app, '/cash-vouchers/unlink', { jeNo: VOUCHER })).status).toBe(200);
    expect(await vouchers(app)).toEqual([]);
  });

  test('needs the right to mark payment records', async () => {
    const { sb } = harness();
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('supabase' as never, sb as never);
      c.set('companyId' as never, CO as never);
      c.set('houzsUser' as never, { name: 'Clerk', permissions_set: ['scm.accounting.view'] } as never);
      c.set('allowedCompanyIds' as never, [CO] as never);
      await next();
    });
    app.post('/cash-vouchers/link', cashVoucherLink as never);
    expect((await link(app, ['c1'])).status).toBe(403);
    expect(sb.tables.acc_bank_card_settlements).toEqual([]);
  });
});
