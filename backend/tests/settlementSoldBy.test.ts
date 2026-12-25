// Owner 2026-11-17: 2990's AEON instalment sales are swiped on Houzs's AEON
// terminal, so they land on Houzs's AEON reports with no Houzs sale behind
// them, and Houzs pays 2990 back by voucher — 「houzs 那边的报表要确定这些和
// refund给2990 contra 掉」, then 「可以开始做先」.
//
// Pinned with AEON's report of 30/10 (R21077 RM 3,990.00 and 080405 RM 1,640.00,
// RM 150.88 statement charge, RM 5,411.56 paid): the share of the charge, the
// SETTLEFOR journal, the two doors, Undo, and the report then paying out.
//
// Owner 2026-12-21, two DuitNow QR lines that are another company's: a QR line too,
// and a company with no books here (made-up figures). The bank's credit following
// is tests/qrLinesFollowBank.test.ts.

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { chargeSharesOf, owedOf, qrSoldByLines, soldByLines } from '../src/acc/settlement-sold-by';
import { settlementOtherCompanies, settlementRowSoldBy } from '../src/scm/routes/accounting-settlement-sold-by';
import { settlementRowUnconfirm } from '../src/scm/routes/accounting-settlement';
import { loadPayableBatches } from '../src/acc/bank';

const HOUZS = 1;
const T2990 = 2;

describe('the share of a statement charge', () => {
  test("AEON's RM 150.88 of 30/10 over R21077 and 080405 is RM 106.93 and RM 43.95, as Houzs worked it", () => {
    expect([...chargeSharesOf(15088, [{ id: 1, grossSen: 399000 }, { id: 2, grossSen: 164000 }])]).toEqual([[1, 10693], [2, 4395]]);
  });

  test('the 7/11 report: RM 370.65 over three swipes adds up to the sen', () => {
    const shares = chargeSharesOf(37065, [{ id: 1, grossSen: 324000 }, { id: 2, grossSen: 164000 }, { id: 3, grossSen: 434000 }]);
    expect([...shares.values()]).toEqual([13025, 6593, 17447]);
    expect([...shares.values()].reduce((a, b) => a + b, 0)).toBe(37065);
  });

  test('a rebate is shared the same way, negative; a refund line takes none; no charge, no share', () => {
    expect([...chargeSharesOf(-100, [{ id: 1, grossSen: 100 }, { id: 2, grossSen: 200 }, { id: 3, grossSen: -50 }])])
      .toEqual([[1, -33], [2, -67], [3, 0]]);
    expect([...chargeSharesOf(0, [{ id: 1, grossSen: 100 }])]).toEqual([[1, 0]]);
  });
});

describe('the SETTLEFOR journal', () => {
  const accounts = { transitAccountCode: '326-0000', linkAccountCode: '350-0070', feeAccountCode: '900-T009' };

  test("R21077: the gross onto 350-0070, AEON's fee and its RM 106.93 share back out of it — RM 3,835.19 owed, what Houzs paid back", () => {
    const lines = soldByLines(accounts, { acquirerCode: 'AEON', txnDate: '2026-10-30', ref: 'R21077', grossSen: 399000, feeSen: 4788, chargeShareSen: 10693, soldBy: '2990' });
    expect(lines.map((l) => [l.accountCode, l.debitSen, l.creditSen])).toEqual([
      ['326-0000', 399000, 0], ['350-0070', 0, 399000],
      ['350-0070', 4788, 0], ['326-0000', 0, 4788],
      ['350-0070', 10693, 0], ['900-T009', 0, 10693],
    ]);
    expect(owedOf({ grossSen: 399000, feeSen: 4788, chargeShareSen: 10693 })).toBe(383519);
  });

  test('no fee and no share books the gross alone; a rebate share books back the other way', () => {
    const plain = soldByLines(accounts, { acquirerCode: 'AEON', txnDate: '2026-10-30', ref: null, grossSen: 1000, feeSen: 0, chargeShareSen: 0, soldBy: '2990' });
    expect(plain.map((l) => [l.accountCode, l.debitSen, l.creditSen])).toEqual([['326-0000', 1000, 0], ['350-0070', 0, 1000]]);
    const rebate = soldByLines(accounts, { acquirerCode: 'AEON', txnDate: '2026-10-30', ref: null, grossSen: 1000, feeSen: 0, chargeShareSen: -5, soldBy: '2990' });
    expect(rebate.slice(2).map((l) => [l.accountCode, l.debitSen, l.creditSen])).toEqual([['350-0070', 0, 5], ['900-T009', 5, 0]]);
  });

  test('a DuitNow QR: whole, from the bank it went straight into', () => {
    const lines = qrSoldByLines({ bankAccountCode: '310-0010', linkAccountCode: '350-0070' }, { acquirerCode: 'HLB', txnDate: '2026-10-31', grossSen: 120000, soldBy: '2990' });
    expect(lines.map((l) => [l.accountCode, l.debitSen, l.creditSen])).toEqual([['310-0010', 120000, 0], ['350-0070', 0, 120000]]);
  });
});

const line = (over: Partial<Row> & { id: number }): Row => ({
  batch_id: 435, company_id: HOUZS, acquirer_code: 'AEON', line_no: over.id - 10, txn_date: '2026-10-30', ref: null,
  gross_sen: 0, fee_sen: 0, net_sen: 0, bucket: 'NEEDS_CONFIRM', match_reason: null, confirmed_at: null, confirmed_by: null,
  posted_je_no: null, posted_je_id: null, notes: 'No payment matches this amount', matched_with_row_id: null, not_this: null,
  channel: null, sold_by_company_id: null, sold_by_account_code: null, ...over,
});

function harness(over: Record<string, Row[]> = {}) {
  const db: Record<string, Row[]> = {
    companies: [{ id: HOUZS, code: 'HOUZS', name: 'Houzs Century' }, { id: T2990, code: '2990', name: "2990's Home" }, { id: 3, code: 'CONTS', name: 'The Conts' }],
    accounts: [
      ...['310-0010', '326-0000', '900-T009'].map((account_code) => ({ company_id: HOUZS, account_code, account_name: account_code, parent_code: null, is_active: true })),
      { company_id: HOUZS, account_code: '350-0000', account_name: 'LOAN TO RELATED PARTIES', parent_code: null, is_active: true },
      { company_id: HOUZS, account_code: '350-0070', account_name: 'LOAN TO RELATED PARTY - 2990 HOME SDN BHD', parent_code: '350-0000', is_active: true },
    ],
    acc_account_roles: [],
    acc_acquirers: [{
      company_id: HOUZS, code: 'AEON', display_name: 'AEON', transit_account_code: '326-0000', fee_account_code: '900-T009',
      bank_account_code: '310-0010', date_tolerance_days: 3, is_active: true, so_names: [],
    }],
    acc_company_links: [{ company_id: HOUZS, other_company_id: T2990, account_code: '350-0070' }],
    acc_settlement_batches: [{
      id: 435, company_id: HOUZS, acquirer_code: 'AEON', file_name: '20261030_000458030232406.csv', period_from: '2026-10-30', period_to: '2026-10-30',
      gross_sen: 563000, fee_sen: 6756, net_sen: 556244, stated_net_sen: 541156, adjustment_sen: 15088, adjustment_je_no: null, status: 'OPEN',
    }],
    acc_settlement_rows: [
      line({ id: 11, ref: 'R21077', gross_sen: 399000, fee_sen: 4788, net_sen: 394212 }),
      line({ id: 12, ref: '080405', gross_sen: 164000, fee_sen: 1968, net_sen: 162032, bucket: 'UNMATCHED' }),
    ],
    acc_settlement_matches: [], acc_settlement_receipts: [], acc_settlement_payout_batches: [],
    journal_entries: [], journal_entry_lines: [],
    acc_bank_statements: [], acc_bank_statement_lines: [], acc_bank_statement_matches: [], acc_bank_month_locks: [],
    ...over,
  };
  const sb = fakeSb(db, {}, [], ['acc_settlement_rows', 'acc_settlement_batches']);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, HOUZS as never);
    c.set('houzsUser' as never, { name: 'Chew', permissions_set: ['scm.payment_voucher.post'] } as never);
    c.set('allowedCompanyIds' as never, [HOUZS] as never);
    await next();
  });
  app.get('/settlement/other-companies', settlementOtherCompanies as never);
  app.post('/settlement/rows/:id/sold-by', settlementRowSoldBy as never);
  app.post('/settlement/rows/:id/unconfirm', settlementRowUnconfirm as never);
  return { app, sb, db };
}

const post = (app: Hono, path: string, body: Record<string, unknown>) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const soldBy = (app: Hono, rowId: number, body: Record<string, unknown> = { companyId: T2990 }) => post(app, `/settlement/rows/${rowId}/sold-by`, body);

/** The standing (not reversed) entry of a source document, as [account, debit, credit] lines; null when none stands. */
function standing(db: Record<string, Row[]>, sourceType: string, docNo: string) {
  const e = (db.journal_entries ?? []).find((x) => x.source_type === sourceType && x.source_doc_no === docNo && !x.reversed);
  return e ? (db.journal_entry_lines ?? []).filter((l) => l.journal_entry_id === e.id).map((l) => [l.account_code, Number(l.debit_sen), Number(l.credit_sen)]) : null;
}
/** Related parties kept only as an account, beside 2990's under one header; one closed, one under another header. */
const PARTIES: Row[] = [
  { company_id: HOUZS, account_code: '350-0040', account_name: 'Second Party', parent_code: '350-0000', is_active: true },
  { company_id: HOUZS, account_code: '350-0010', account_name: 'LOAN TO RELATED PARTY - FIRST PARTY SDN BHD', parent_code: '350-0000', is_active: true },
  { company_id: HOUZS, account_code: '350-0011', account_name: 'LOAN TO RELATED PARTY - CLOSED SDN BHD', parent_code: '350-0000', is_active: false },
  { company_id: HOUZS, account_code: '405-0001', account_name: 'A CREDITOR', parent_code: '405-0000', is_active: true },
  { company_id: T2990, account_code: '350-0110', account_name: 'LOAN TO RELATED PARTY - HOUZS CENTURY SDN. BHD.', parent_code: '350-0000', is_active: true },
];

/** What every entry leaves on one account, debit positive — a reversed entry and its contra net to nothing. */
const balance = (db: Record<string, Row[]>, account: string): number => (db.journal_entry_lines ?? [])
  .filter((l) => l.account_code === account).reduce((s, l) => s + Number(l.debit_sen) - Number(l.credit_sen), 0);

describe('Merchant Recon: a line is another company\'s sale', () => {
  test('offers 2990 with the account it is booked to', async () => {
    const { app } = harness();
    const res = await app.request('/settlement/other-companies');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      companies: [{ companyId: T2990, code: '2990', name: "2990's Home", accountCode: '350-0070', accountName: 'LOAN TO RELATED PARTY - 2990 HOME SDN BHD', usable: true }],
      others: [],
    });
  });

  test('and the related parties with no books here: the live accounts beside it, by the name on each', async () => {
    const { app, db } = harness();
    db.accounts!.push(...PARTIES);
    const { others } = await (await app.request('/settlement/other-companies')).json() as { others: unknown };
    expect(others).toEqual([
      { name: 'FIRST PARTY SDN BHD', accountCode: '350-0010', accountName: 'LOAN TO RELATED PARTY - FIRST PARTY SDN BHD' },
      { name: 'Second Party', accountCode: '350-0040', accountName: 'Second Party' },
    ]);
  });

  test('R21077 booked as 2990\'s: RM 3,835.19 owed on 350-0070, the statement charge booked once, the line confirmed', async () => {
    const { app, db } = harness();
    const res = await soldBy(app, 11, { companyId: T2990, note: '2990-SO-2611-017' });
    expect(res.status).toBe(200);
    const body = await res.json() as { status: string; jeNo: string; owedSen: number; chargeShareSen: number; accountCode: string; soldBy: string };
    expect(body).toMatchObject({ status: 'confirmed', owedSen: 383519, chargeShareSen: 10693, accountCode: '350-0070', soldBy: '2990' });

    expect(standing(db, 'SETTLEFOR', 'SETTLEFOR-11')).toEqual([
      ['326-0000', 399000, 0], ['350-0070', 0, 399000],
      ['350-0070', 4788, 0], ['326-0000', 0, 4788],
      ['350-0070', 10693, 0], ['900-T009', 0, 10693],
    ]);
    expect(standing(db, 'SETTLEADJ', 'SETTLEADJ-435')).toEqual([['900-T009', 15088, 0], ['326-0000', 0, 15088]]);

    const row = db.acc_settlement_rows!.find((r) => r.id === 11)!;
    expect(row).toMatchObject({ bucket: 'MATCHED', sold_by_company_id: T2990, posted_je_no: body.jeNo, notes: 'Sold by 2990: 2990-SO-2611-017' });
    expect(row.confirmed_at).toBeTruthy();
    expect(balance(db, '350-0070')).toBe(-383519);
  });

  test('both lines 2990\'s: the report pays out its RM 5,411.56, which is what Houzs owes 2990 and what clears card clearing', async () => {
    const { app, sb, db } = harness();
    expect((await soldBy(app, 11)).status).toBe(200);
    const second = await soldBy(app, 12);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ owedSen: 157637, chargeShareSen: 4395 });

    const payable = await loadPayableBatches(sb, HOUZS);
    expect(payable.ok && payable.batches.map((b) => [b.id, b.outstandingSen])).toEqual([[435, 541156]]);
    expect(balance(db, '326-0000')).toBe(541156);
    expect(balance(db, '350-0070')).toBe(-541156);
    expect(balance(db, '900-T009')).toBe(0);
    /* The statement charge was booked once, by the first press. */
    expect((db.journal_entries ?? []).filter((e) => e.source_type === 'SETTLEADJ')).toHaveLength(1);
  });

  test('refused: a company with no account here, this company itself, a set-aside line, a line matched to a sale here, a confirmed line', async () => {
    const { app, db } = harness({
      acc_settlement_matches: [{ id: 1, settlement_row_id: 12, company_id: HOUZS, payment_source: 'SOPAY', payment_id: 'p1', doc_no: 'HC-SO-2610-340', amount_sen: 164000 }],
    });
    expect(await (await soldBy(app, 11, { companyId: 3 })).json()).toMatchObject({ error: 'no_link' });
    expect((await soldBy(app, 11, { companyId: HOUZS })).status).toBe(400);
    expect(await (await soldBy(app, 12)).json()).toMatchObject({ error: 'linked' });

    db.acc_settlement_rows!.find((r) => r.id === 11)!.bucket = 'IGNORED';
    expect(await (await soldBy(app, 11)).json()).toMatchObject({ error: 'ignored' });
    db.acc_settlement_rows!.find((r) => r.id === 11)!.bucket = 'NEEDS_CONFIRM';

    expect((await soldBy(app, 11)).status).toBe(200);
    const again = await soldBy(app, 11);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: 'already_confirmed' });
    expect((db.journal_entries ?? []).filter((e) => e.source_type === 'SETTLEFOR')).toHaveLength(1);
  });

  test('Undo reverses the SETTLEFOR journal and puts the line back to decide; it can then be booked again', async () => {
    const { app, db } = harness();
    expect((await soldBy(app, 11, { companyId: T2990, note: '2990-SO-2611-017' })).status).toBe(200);
    const undone = await post(app, '/settlement/rows/11/unconfirm', {});
    expect(undone.status).toBe(200);
    expect(await undone.json()).toMatchObject({ ok: true });

    expect(standing(db, 'SETTLEFOR', 'SETTLEFOR-11')).toBeNull();
    expect((db.journal_entries ?? []).some((e) => e.source_type === 'SETTLEFOR_REVERSAL')).toBe(true);
    expect(balance(db, '350-0070')).toBe(0);
    const row = db.acc_settlement_rows!.find((r) => r.id === 11)!;
    expect(row).toMatchObject({ bucket: 'NEEDS_CONFIRM', sold_by_company_id: null, confirmed_at: null, posted_je_no: null, notes: null });

    expect((await soldBy(app, 11)).status).toBe(200);
    expect(standing(db, 'SETTLEFOR', 'SETTLEFOR-11')).toHaveLength(6);
  });

  test('Undo is refused while money is recorded received against the report', async () => {
    const { app, db } = harness();
    expect((await soldBy(app, 11)).status).toBe(200);
    db.acc_settlement_receipts!.push({ id: 1, batch_id: 435, company_id: HOUZS, amount_sen: 541156, charge_sen: 0, bank_line_id: 966 });
    const undone = await post(app, '/settlement/rows/11/unconfirm', {});
    expect(undone.status).toBe(409);
    expect(await undone.json()).toMatchObject({ error: 'has_receipts' });
    expect(standing(db, 'SETTLEFOR', 'SETTLEFOR-11')).not.toBeNull();
  });
});

/* Owner 2026-12-21: 「同时有两笔是别的公司的」 — two DuitNow QR lines — and 「有没有办法我
   在这个merchant recon 界面按就好？」. A QR line's money is in the bank already, so its
   entry is on the bank itself and never on card clearing. */
describe('a DuitNow QR line is another company\'s money', () => {
  const qrHarness = (over: Record<string, Row[]> = {}) => {
    const h = harness({ acc_settlement_rows: [
      line({ id: 11, gross_sen: 120000, net_sen: 120000, bucket: 'UNMATCHED', channel: 'QR', txn_date: '2026-10-31' }),
      line({ id: 12, ref: '080405', gross_sen: 164000, fee_sen: 1968, net_sen: 162032, bucket: 'UNMATCHED' }),
    ], ...over });
    h.db.accounts!.push(...PARTIES);
    return h;
  };
  const closed = (month: string): Row => ({
    company_id: HOUZS, account_code: '310-0010', period_month: `${month}-01`, locked_by: 'Finance', locked_at: '2026-12-02T01:00:00Z', released_at: null, statement_count: 1, was_complete: true,
  });
  const rowOf = (db: Record<string, Row[]>, id: number) => db.acc_settlement_rows!.find((r) => r.id === id)!;
  const entryOf = (db: Record<string, Row[]>, id: number) => db.journal_entries!.find((e) => e.source_type === 'SETTLEFOR' && e.source_doc_no === `SETTLEFOR-${id}` && !e.reversed);

  test('2990\'s: bank to 350-0070 for all of it on the QR\'s own day; no fee, no statement charge', async () => {
    const { app, db } = qrHarness();
    const res = await soldBy(app, 11);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'confirmed', owedSen: 120000, chargeShareSen: 0, accountCode: '350-0070', soldBy: '2990', entryDate: '2026-10-31' });
    expect(standing(db, 'SETTLEFOR', 'SETTLEFOR-11')).toEqual([['310-0010', 120000, 0], ['350-0070', 0, 120000]]);
    expect(entryOf(db, 11)).toMatchObject({ entry_date: '2026-10-31' });
    expect((db.journal_entries ?? []).some((e) => e.source_type === 'SETTLEADJ')).toBe(false);
    expect(rowOf(db, 11)).toMatchObject({ bucket: 'MATCHED', sold_by_company_id: T2990, sold_by_account_code: null, notes: 'Sold by 2990' });
  });

  test('a company with no books here, by its account — a QR line, and a card line less its fee', async () => {
    const { app, db } = qrHarness();
    db.acc_settlement_batches![0]!.adjustment_sen = 0;
    expect(await (await soldBy(app, 11, { accountCode: '350-0010', note: 'C-17' })).json()).toMatchObject({ accountCode: '350-0010', soldBy: 'FIRST PARTY SDN BHD', owedSen: 120000 });
    expect(standing(db, 'SETTLEFOR', 'SETTLEFOR-11')).toEqual([['310-0010', 120000, 0], ['350-0010', 0, 120000]]);
    expect(rowOf(db, 11)).toMatchObject({ sold_by_company_id: null, sold_by_account_code: '350-0010', notes: 'Sold by FIRST PARTY SDN BHD: C-17' });

    expect((await soldBy(app, 12, { accountCode: '350-0040' })).status).toBe(200);
    expect(balance(db, '350-0040')).toBe(-162032);
    expect(rowOf(db, 12)).toMatchObject({ sold_by_account_code: '350-0040' });

    expect((await post(app, '/settlement/rows/11/unconfirm', {})).status).toBe(200);
    expect(rowOf(db, 11)).toMatchObject({ bucket: 'NEEDS_CONFIRM', sold_by_company_id: null, sold_by_account_code: null, confirmed_at: null, notes: null });
    expect(balance(db, '350-0010')).toBe(0);
    expect(balance(db, '310-0010')).toBe(0);
  });

  test('an account that is not a live related party\'s is refused, and nothing is booked', async () => {
    const { app, db } = qrHarness();
    for (const accountCode of ['310-0010', '350-0011', '350-0000', '405-0001', '350-0110', '350-0070']) {
      const res = await soldBy(app, 11, { accountCode });
      expect([accountCode, res.status, ((await res.json()) as { error: string }).error]).toEqual([accountCode, 409, 'no_link']);
    }
    expect((await soldBy(app, 11, {})).status).toBe(400);
    expect(db.journal_entries).toEqual([]);
  });

  test('its month closed on that bank: the first day of the next open one, and the reply says the day', async () => {
    const { app, db } = qrHarness({ acc_bank_month_locks: [closed('2026-10'), closed('2026-11'), { ...closed('2026-12'), released_at: '2026-12-03T01:00:00Z' }, { ...closed('2026-12'), account_code: '310-0020' }] });
    expect(await (await soldBy(app, 11)).json()).toMatchObject({ entryDate: '2026-12-01' });
    expect(entryOf(db, 11)).toMatchObject({ entry_date: '2026-12-01' });
  });

  test('a merchant with no bank set is refused: where the money went is not known', async () => {
    const { app, db } = qrHarness();
    db.acc_acquirers![0]!.bank_account_code = null;
    const res = await soldBy(app, 11);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'no_bank' });
    expect(db.journal_entries).toEqual([]);
  });

  test('a press that posted but did not stamp is finished by the same company only', async () => {
    const { app, db } = qrHarness();
    expect((await soldBy(app, 11, { accountCode: '350-0010' })).status).toBe(200);
    Object.assign(rowOf(db, 11), { bucket: 'UNMATCHED', confirmed_at: null, posted_je_no: null, posted_je_id: null, sold_by_account_code: null, notes: null });

    const other = await soldBy(app, 11);
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ error: 'booked_elsewhere' });
    expect(rowOf(db, 11)).toMatchObject({ confirmed_at: null });

    expect((await soldBy(app, 11, { accountCode: '350-0010' })).status).toBe(200);
    expect((db.journal_entries ?? []).filter((e) => e.source_type === 'SETTLEFOR')).toHaveLength(1);
    expect(rowOf(db, 11)).toMatchObject({ sold_by_account_code: '350-0010', posted_je_no: entryOf(db, 11)!.je_no });
  });

  test('Undo does not wait for the card payout, which is not its money; it is refused once its month is closed', async () => {
    const { app, db } = qrHarness();
    expect((await soldBy(app, 11)).status).toBe(200);
    db.acc_settlement_receipts!.push({ id: 1, batch_id: 435, company_id: HOUZS, amount_sen: 162032, charge_sen: 0, bank_line_id: 966 });
    db.acc_bank_month_locks!.push(closed('2026-10'));
    const refused = await post(app, '/settlement/rows/11/unconfirm', {});
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: 'month_locked', message: expect.stringContaining('310-0010 2026-10 was closed by Finance on 2026-12-02') });
    expect(rowOf(db, 11).confirmed_at).toBeTruthy();

    db.acc_bank_month_locks!.length = 0;
    expect((await post(app, '/settlement/rows/11/unconfirm', {})).status).toBe(200);
    expect(balance(db, '310-0010')).toBe(0);
  });
});

/* Production, 2026-11-17: Merchant Recon showed no 「2990 的单」 — GET
   /settlement/other-companies answered 500 "Could not find the table
   'scm.companies' in the schema cache". The SCM client is pinned to `scm` and
   the companies master lives in `public` (docs/bugs/0522); the fake has one
   namespace, so here the scm side is made to answer as production does. */
describe('the companies master is read from public', () => {
  test('the button is offered when the scm client has no companies table', async () => {
    const { app, sb } = harness();
    const fake = sb as unknown as { from: (t: string) => unknown; schema: (s: string) => unknown };
    const realFrom = fake.from;
    const publicSide = { ...fake, from: realFrom };
    const missing = () => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'in', 'eq', 'order']) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) => ok({ data: null, error: { code: 'PGRST205', message: "Could not find the table 'scm.companies' in the schema cache" } });
      return q;
    };
    fake.from = (t: string) => (t === 'companies' ? missing() : realFrom(t));
    fake.schema = (s: string) => (s === 'public' ? publicSide : fake);

    const res = await app.request('/settlement/other-companies');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ companies: [{ companyId: T2990, code: '2990', accountCode: '350-0070', usable: true }] });
    expect((await soldBy(app, 11)).status).toBe(200);
  });
});
