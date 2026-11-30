// Owner 2026-11-30: 「我有注意到就是我的umatch 那边没有包括cash, 然后recon 时也要包括
// cash, 因为sales person可能会放错」. A payment keyed as cash may be a CDM deposit, or a
// transfer the till keyed as cash; a bank credit takes it in the way it takes card
// payments no report carries (acc/bank-card-match, acc/bank-card-settle):
//
//     Dr Bank           the credit
//         Cr Cash       each cash payment, from the account its own receipt put it on
//
// Cash goes into the bank whole: a credit short of the cash ticked is a wrong tick,
// never a charge, and a card charge's cap reads the card payments alone.

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { planCardMatch, type CardForMatch } from '../src/acc/bank-card-match';
import { bankCardPayments, bankLineMatchWithCards } from '../src/scm/routes/accounting-bank-cards';
import { bankLineUndo } from '../src/scm/routes/accounting-bank';

const CO = 2;

describe('the plan with cash', () => {
  const cash = (id: string, sen: number): CardForMatch => ({ source: 'SOPAY', id, docNo: `SO-${id}`, approvalCode: null, grossSen: sen, clearingAccountCode: '320-0000', isCash: true });
  const card = (id: string, sen: number): CardForMatch => ({ source: 'SOPAY', id, docNo: `SO-${id}`, approvalCode: 'A1', grossSen: sen, clearingAccountCode: '326-0040', isCash: false });
  const plan = (lineSen: number, cards: CardForMatch[], feeAccountCode: string | null = '900-T009') => planCardMatch({
    lineSen, entries: [], cards, bankAccountCode: '310-0020', feeAccountCode, bankRef: 'CDM Deposit',
  });

  test('a CDM deposit of the cash ticked: bank in, cash out, no charge', () => {
    const p = plan(123400, [cash('c1', 123400)]);
    if (!p.ok) throw new Error(p.message);
    expect(p.lines.map((l) => [l.accountCode, l.debitSen, l.creditSen])).toEqual([['310-0020', 123400, 0], ['320-0000', 0, 123400]]);
    expect(p.lines[0]!.notes).toBe('Cash payments taken in — CDM Deposit');
    expect(p.lines[1]!.notes).toBe('SO-c1 · keyed as cash');
  });

  test('cash takes no charges account at all', () => {
    expect(plan(123400, [cash('c1', 123400)], null)).toMatchObject({ ok: true, chargeSen: 0 });
  });

  test('a credit short of the cash ticked is a wrong tick, not a charge', () => {
    expect(plan(122400, [cash('c1', 123400)])).toMatchObject({ ok: false, status: 'cash_short' });
  });

  test('beside card payments, the charge cap reads the card payments alone', () => {
    /* RM 1,234 cash + RM 1,000 card; RM 100 kept is 10% of the card — allowed; RM 100.01 is not. */
    expect(plan(213400, [cash('c1', 123400), card('k1', 100000)])).toMatchObject({ ok: true, chargeSen: 10000, chargePct: 10 });
    expect(plan(213399, [cash('c1', 123400), card('k1', 100000)])).toMatchObject({ ok: false, status: 'charge_too_big' });
  });

  test('a charge with no charges account is refused', () => {
    expect(plan(214400, [cash('c1', 123400), card('k1', 100000)], null)).toMatchObject({ ok: false, status: 'no_fee_account' });
  });
});

/* A CDM deposit on Hong Leong, and the cash order it banks. */
const CDM: Row = {
  id: 53, statement_id: 32, company_id: CO, line_no: 53, booked_on: '2026-11-10', amount_sen: 123400,
  state: 'OPEN', kind: 'OTHER', reference: null, description: 'CDM Deposit', posted_je_no: null, note: null,
};

function harness(extra: Record<string, Row[]> = {}) {
  const sb = fakeSb(
    {
      companies: [{ id: CO, code: '2990' }],
      accounts: ['310-0020', '320-0000', '300-0000', '900-T009', '326-0040'].map((account_code) => ({ company_id: CO, account_code, account_name: account_code, parent_code: null, is_active: true })),
      acc_account_roles: [],
      acc_acquirers: [
        { company_id: CO, code: 'HLB', display_name: 'HLB', transit_account_code: '326-0040', fee_account_code: '900-T009', bank_account_code: '310-0020', date_tolerance_days: 3, is_active: true, so_names: [] },
      ],
      acc_bank_statements: [{ id: 32, company_id: CO, account_code: '310-0020', period_from: '2026-11-01', period_to: '2026-11-23' }],
      acc_bank_statement_lines: [{ ...CDM }],
      acc_bank_statement_matches: [], acc_bank_month_locks: [], acc_bank_card_settlements: [],
      acc_settlement_batches: [], acc_settlement_rows: [], acc_settlement_matches: [], acc_settlement_receipts: [],
      acc_previous_payment_records: [], acc_official_receipts: [], sales_invoice_payments: [],
      mfg_sales_orders: [{ company_id: CO, doc_no: '2990-SO-2611-900', debtor_name: 'Walk-in', status: 'CONFIRMED', salesperson_id: null }],
      mfg_sales_order_payments: [
        { id: 'c78', company_id: CO, so_doc_no: '2990-SO-2611-900', paid_at: '2026-11-10', amount_sen: 123400, method: 'cash', merchant_provider: null, approval_code: null, account_sheet: 'Cash', collected_by: null, created_by: null },
      ],
      journal_entries: [{ id: 'je-c78', company_id: CO, je_no: '2990-JE-2611-9001', entry_date: '2026-11-10', source_type: 'SOPAY', source_doc_no: 'c78', posted: true, reversed: false }],
      journal_entry_lines: [
        { journal_entry_id: 'je-c78', company_id: CO, line_no: 1, account_code: '320-0000', debit_sen: 123400, credit_sen: 0 },
        { journal_entry_id: 'je-c78', company_id: CO, line_no: 2, account_code: '300-0000', debit_sen: 0, credit_sen: 123400 },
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
  app.get('/bank/card-payments', bankCardPayments as never);
  app.post('/bank/lines/:id/match-with-cards', bankLineMatchWithCards as never);
  app.post('/bank/lines/:id/undo', bankLineUndo as never);
  return { app, sb };
}

const post = (app: Hono, path: string, body: Record<string, unknown>) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('Bank Recon takes cash in', () => {
  test('lists the cash payment as cash, and the CDM deposit takes it in whole', async () => {
    const { app, sb } = harness();
    const listed = (await (await app.request('/bank/card-payments?to=2026-11-30')).json()) as { payments: Array<{ id: string; kind: string; docNo: string }> };
    expect(listed.payments).toEqual([expect.objectContaining({ id: 'c78', kind: 'cash', docNo: '2990-SO-2611-900' })]);

    const res = await post(app, '/bank/lines/53/match-with-cards', { jeNos: [], cardPayments: [{ source: 'SOPAY', id: 'c78' }] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { jeNo: string; chargeSen: number; bankSen: number };
    expect(body).toMatchObject({ chargeSen: 0, bankSen: 123400 });
    const je = (sb.tables.journal_entries as Row[]).find((e) => e.je_no === body.jeNo)!;
    expect(je).toMatchObject({ source_type: 'SETTLECARD', entry_date: '2026-11-10' });
    const legs = (sb.tables.journal_entry_lines as Row[]).filter((l) => l.journal_entry_id === je.id).map((l) => [l.account_code, l.debit_sen, l.credit_sen]);
    expect(legs).toEqual(expect.arrayContaining([['310-0020', 123400, 0], ['320-0000', 0, 123400]]));
    expect(legs).toHaveLength(2);
    expect((sb.tables.acc_bank_card_settlements as Row[]).map((r) => [r.payment_id, r.clearing_account_code])).toEqual([['c78', '320-0000']]);
    expect((sb.tables.acc_bank_statement_lines as Row[]).find((l) => l.id === 53)).toMatchObject({ state: 'POSTED', posted_je_no: body.jeNo });

    const again = (await (await app.request('/bank/card-payments?to=2026-11-30')).json()) as { payments: unknown[] };
    expect(again.payments).toEqual([]);

    /* Undo gives it back. */
    expect((await post(app, '/bank/lines/53/undo', {})).status).toBe(200);
    const back = (await (await app.request('/bank/card-payments?to=2026-11-30')).json()) as { payments: Array<{ id: string }> };
    expect(back.payments.map((p) => p.id)).toEqual(['c78']);
  });

  test('a deposit short of the cash ticked writes nothing', async () => {
    const { app, sb } = harness({ acc_bank_statement_lines: [{ ...CDM, amount_sen: 120000 }] });
    const res = await post(app, '/bank/lines/53/match-with-cards', { jeNos: [], cardPayments: [{ source: 'SOPAY', id: 'c78' }] });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'cash_short' });
    expect(sb.tables.acc_bank_card_settlements).toEqual([]);
    expect((sb.tables.journal_entries as Row[]).some((e) => e.source_type === 'SETTLECARD')).toBe(false);
  });

  test("cash whose receipt is not on the cash account is refused", async () => {
    const { app, sb } = harness({
      journal_entry_lines: [
        { journal_entry_id: 'je-c78', company_id: CO, line_no: 1, account_code: '310-0020', debit_sen: 123400, credit_sen: 0 },
        { journal_entry_id: 'je-c78', company_id: CO, line_no: 2, account_code: '300-0000', debit_sen: 0, credit_sen: 123400 },
      ],
    });
    const res = await post(app, '/bank/lines/53/match-with-cards', { jeNos: [], cardPayments: [{ source: 'SOPAY', id: 'c78' }] });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toMatch(/cash account 320-0000/);
    expect(sb.tables.acc_bank_card_settlements).toEqual([]);
  });
});
