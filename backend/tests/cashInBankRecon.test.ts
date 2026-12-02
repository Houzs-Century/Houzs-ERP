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

/* Owner 2026-11-30: 一张单的现金可以对两次存款. One payment's cash banked by two CDM
   deposits (or two payments by two deposits split another way) is one take-in: the
   credits are ticked together, cash alone, no entries; one journal, each credit
   matched to it for its own amount, and undoing any one of them undoes the group. */
describe('cash banked over several deposits', () => {
  const D1: Row = { ...CDM, id: 61, line_no: 61, booked_on: '2026-09-13', amount_sen: 75000, description: 'CDM CASH DEPOSIT' };
  const D2: Row = { ...CDM, id: 62, line_no: 62, booked_on: '2026-09-14', amount_sen: 3000, description: 'CDM CASH DEPOSIT' };
  const cashPay = (id: string, doc: string, sen: number): Row[] => [
    { id, company_id: CO, so_doc_no: doc, paid_at: '2026-09-13', amount_sen: sen, method: 'cash', merchant_provider: null, approval_code: null, account_sheet: 'Cash', collected_by: null, created_by: null },
  ];
  const cashJe = (id: string, sen: number) => ({
    je: [{ id: `je-${id}`, company_id: CO, je_no: `JE-${id}`, entry_date: '2026-09-13', source_type: 'SOPAY', source_doc_no: id, posted: true, reversed: false }],
    lines: [
      { journal_entry_id: `je-${id}`, company_id: CO, line_no: 1, account_code: '320-0000', debit_sen: sen, credit_sen: 0 },
      { journal_entry_id: `je-${id}`, company_id: CO, line_no: 2, account_code: '300-0000', debit_sen: 0, credit_sen: sen },
    ],
  });
  const world = (lines: Row[], pays: Array<[string, string, number]>, extra: Record<string, Row[]> = {}) => {
    const jes = pays.map(([id, , sen]) => cashJe(id, sen));
    return harness({
      acc_bank_statement_lines: lines.map((l) => ({ ...l })),
      mfg_sales_orders: pays.map(([, doc]) => ({ company_id: CO, doc_no: doc, debtor_name: 'Walk-in', status: 'CONFIRMED', salesperson_id: null })),
      mfg_sales_order_payments: pays.flatMap(([id, doc, sen]) => cashPay(id, doc, sen)),
      journal_entries: jes.flatMap((j) => j.je),
      journal_entry_lines: jes.flatMap((j) => j.lines),
      ...extra,
    });
  };

  test('two deposits bank one payment: one journal on the later day, each credit matched for its own amount', async () => {
    const { app, sb } = world([D1, D2], [['c1', 'HC-SO-9001', 78000]]);
    const res = await post(app, '/bank/lines/61/match-with-cards', { jeNos: [], cardPayments: [{ source: 'SOPAY', id: 'c1' }], lineIds: [61, 62] });
    expect(res.status).toBe(200);
    const { jeNo } = (await res.json()) as { jeNo: string };
    const je = (sb.tables.journal_entries as Row[]).find((e) => e.je_no === jeNo)!;
    expect(je).toMatchObject({ source_type: 'SETTLECARD', entry_date: '2026-09-14' });
    const legs = (sb.tables.journal_entry_lines as Row[]).filter((l) => l.journal_entry_id === je.id).map((l) => [l.account_code, l.debit_sen, l.credit_sen]);
    expect(legs).toEqual(expect.arrayContaining([['310-0020', 78000, 0], ['320-0000', 0, 78000]]));
    const lines = (sb.tables.acc_bank_statement_lines as Row[]).filter((l) => [61, 62].includes(Number(l.id)));
    expect(lines.map((l) => [l.id, l.state, l.posted_je_no])).toEqual([[61, 'POSTED', jeNo], [62, 'POSTED', jeNo]]);
    const matches = (sb.tables.acc_bank_statement_matches as Row[]).map((m) => [m.bank_line_id, m.je_no, m.amount_sen]);
    expect(matches).toEqual([[61, jeNo, 75000], [62, jeNo, 3000]]);
    expect((sb.tables.acc_bank_card_settlements as Row[]).map((r) => [r.bank_line_id, r.payment_id])).toEqual([[61, 'c1']]);
  });

  test('undoing the second deposit undoes the group: both reopen, the journal is reversed, the cash waits again', async () => {
    const { app, sb } = world([D1, D2], [['c1', 'HC-SO-9001', 78000]]);
    const done = (await (await post(app, '/bank/lines/61/match-with-cards', { jeNos: [], cardPayments: [{ source: 'SOPAY', id: 'c1' }], lineIds: [61, 62] })).json()) as { jeNo: string };
    const res = await post(app, '/bank/lines/62/undo', {});
    expect(res.status).toBe(200);
    expect((sb.tables.acc_bank_statement_lines as Row[]).filter((l) => [61, 62].includes(Number(l.id))).map((l) => l.state)).toEqual(['OPEN', 'OPEN']);
    expect(sb.tables.acc_bank_statement_matches).toEqual([]);
    expect(sb.tables.acc_bank_card_settlements).toEqual([]);
    expect((sb.tables.journal_entries as Row[]).find((e) => e.je_no === done.jeNo)).toMatchObject({ reversed: true });
    const back = (await (await app.request('/bank/card-payments?from=2026-09-01&to=2026-11-30')).json()) as { payments: Array<{ id: string }> };
    expect(back.payments.map((p) => p.id)).toEqual(['c1']);
  });

  test('two deposits bank two payments split another way, as long as the totals agree', async () => {
    const big: Row = { ...D1, amount_sen: 1000000 };
    const small: Row = { ...D2, amount_sen: 400000 };
    const { app, sb } = world([big, small], [['c13', 'HC-SO-9013', 1300000], ['c1k', 'HC-SO-9014', 100000]]);
    const res = await post(app, '/bank/lines/61/match-with-cards', { jeNos: [], cardPayments: [{ source: 'SOPAY', id: 'c13' }, { source: 'SOPAY', id: 'c1k' }], lineIds: [61, 62] });
    expect(res.status).toBe(200);
    expect((sb.tables.acc_bank_statement_matches as Row[]).map((m) => [m.bank_line_id, m.amount_sen])).toEqual([[61, 1000000], [62, 400000]]);
  });

  test('refused, nothing written: entries beside several deposits, a card payment, another account, a deposit already matched', async () => {
    const card: Row = { id: 'k1', company_id: CO, so_doc_no: 'HC-SO-9020', paid_at: '2026-09-13', amount_sen: 3000, method: 'merchant', merchant_provider: 'HLB', approval_code: 'A1', account_sheet: 'Card terminal', collected_by: null, created_by: null };
    const cardJe = { je: { id: 'je-k1', company_id: CO, je_no: 'JE-k1', entry_date: '2026-09-13', source_type: 'SOPAY', source_doc_no: 'k1', posted: true, reversed: false },
      lines: [{ journal_entry_id: 'je-k1', company_id: CO, line_no: 1, account_code: '326-0040', debit_sen: 3000, credit_sen: 0 }, { journal_entry_id: 'je-k1', company_id: CO, line_no: 2, account_code: '300-0000', debit_sen: 0, credit_sen: 3000 }] };
    const { app, sb } = world([D1, D2, { ...D2, id: 63, line_no: 63, statement_id: 33 }, { ...D2, id: 64, line_no: 64, state: 'POSTED', posted_je_no: 'JE-X' }], [['c1', 'HC-SO-9001', 75000]], {
      acc_bank_statements: [
        { id: 32, company_id: CO, account_code: '310-0020', period_from: '2026-09-01', period_to: '2026-09-30' },
        { id: 33, company_id: CO, account_code: '310-0010', period_from: '2026-09-01', period_to: '2026-09-30' },
      ],
    });
    (sb.tables.mfg_sales_order_payments as Row[]).push(card);
    (sb.tables.journal_entries as Row[]).push(cardJe.je);
    (sb.tables.journal_entry_lines as Row[]).push(...cardJe.lines);
    const tryIt = (body: Record<string, unknown>) => post(app, '/bank/lines/61/match-with-cards', { jeNos: [], cardPayments: [{ source: 'SOPAY', id: 'c1' }], ...body });

    const withEntries = await tryIt({ lineIds: [61, 62], jeNos: ['JE-ANY'] });
    expect(withEntries.status).toBe(400);
    expect(await withEntries.json()).toMatchObject({ error: 'one_side' });

    const withCard = await tryIt({ lineIds: [61, 62], cardPayments: [{ source: 'SOPAY', id: 'k1' }] });
    expect(withCard.status).toBe(409);
    expect(await withCard.json()).toMatchObject({ error: 'several_need_cash' });

    const otherAccount = await tryIt({ lineIds: [61, 63] });
    expect(otherAccount.status).toBe(409);
    expect(await otherAccount.json()).toMatchObject({ error: 'other_account' });

    const posted = await tryIt({ lineIds: [61, 64] });
    expect(posted.status).toBe(409);
    expect(await posted.json()).toMatchObject({ error: 'not_open' });

    expect(sb.tables.acc_bank_card_settlements).toEqual([]);
    expect(sb.tables.acc_bank_statement_matches).toEqual([]);
    expect((sb.tables.journal_entries as Row[]).some((e) => e.source_type === 'SETTLECARD')).toBe(false);
  });
});
