// A DuitNow QR credit matched on Bank Recon FIRST (owner 2026-12-15: 「其实不是一个
// match了 merchant report 才到match bank recon 吗？」, then 「做」 to the merchant
// report's line closing by itself). Pinned through the routes a person's press
// goes through, both screens on one database:
//   • matching the credit on Bank Recon, by hand or by the rules, closes the
//     report's QR line, and the report says which credit closed it;
//   • a report uploaded after its credit was matched closes on the way in and
//     asks nobody to choose;
//   • Undo is on Bank Recon: it opens the line again, and Merchant Recon's own
//     Undo and Put back are refused with where to go;
//   • a closing that fails never fails the match it rides on;
//   • a line booked as another company's money (owner 2026-12-21) lets the credit
//     match itself to its journal, alone or beside the report's own sales, and
//     that match holds it until it is undone.
// Which line and which credit is acc/qr-lines-follow-bank's rule, with its tests.

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { bankLineMatch, bankLineUndo, bankLinesMatchGroup, bankStatementAutoMatch, bankUpload } from '../src/scm/routes/accounting-bank';
import { settlementBatchDetail, settlementConfirmRow, settlementIgnoreRow, settlementRowUnconfirm, settlementUpload } from '../src/scm/routes/accounting-settlement';
import { settlementRowSoldBy } from '../src/scm/routes/accounting-settlement-sold-by';

const CO = 2;

const HLB: Row = {
  code: 'HLB', display_name: 'HLB', so_names: [], statement_format: 'CSV', has_unique_ref: true, fee_method: 'stated', date_tolerance_days: 7,
  column_map: { date: 'DATE', ref: 'INVOICE/AUTHO', gross: 'TRXN AMOUNT', fee: 'MDR', net: 'TRXN NET', qr: 'TENURE/CASHOUT*', qr_values: 'DN,WC,WL' },
  total_net_label: null, summary_totals: null, is_active: true,
};

/** A payment keyed Online and its entry, as the ledger view reads it. */
const SALES = [{ id: 'a', sen: 15000, party: 'FIRST CUSTOMER' }, { id: 'b', sen: 20000, party: 'SECOND CUSTOMER' }];
const gl = (jeNo: string, type: string, doc: string, sen: number, party: string | null): Row => ({
  company_id: CO, account_code: '310-0020', je_no: jeNo, entry_date: '2026-03-05', source_type: type, source_doc_no: doc, debit_sen: sen, credit_sen: 0, party_name: party, notes: null,
});

function harness(missing: Record<string, string[]> = {}) {
  const sb = fakeSb(
    {
      accounts: ([['310-0020', null], ['350-0000', null], ['350-0010', '350-0000'], ['350-0110', '350-0000']] as const)
        .map(([account_code, parent_code]) => ({ company_id: CO, account_code, parent_code, account_name: `NAME OF ${account_code}`, is_active: true })),
      companies: [{ id: 1, code: 'HOUZS', name: 'Houzs Century' }],
      acc_company_links: [{ company_id: CO, other_company_id: 1, account_code: '350-0110' }],
      acc_account_roles: [], acc_company_acquirers: [],
      acc_acquirer_config: [HLB],
      acc_acquirers: [{ ...HLB, company_id: CO, transit_account_code: '326-0040', fee_account_code: '900-T009', bank_account_code: '310-0020' }],
      acc_bank_statement_config: [{
        id: 2, company_id: CO, account_code: '310-0020', bank_code: 'HLB', account_no: '00000000001', statement_format: 'CSV', delimiter: null,
        amount_format: 'decimal', credit_indicator: 'CR', is_active: true,
        column_map: { date: ['Date'], description: ['Transaction Description'], reference: ['Ref. No.'], debit: ['Withdrawal'], credit: ['Deposit'], balance: ['Balance'] },
      }],
      acc_bank_recognition_rules: [{
        acquirer_code: 'HLB', pattern: 'CA Credit Advice', match_field: 'both', trading_date_pattern: 'T\\s+(\\d{8})(?!\\d)',
        merchant_pattern: '(\\d{9,})\\s+MERCHAN', sort_order: 1, is_active: true,
      }],
      acc_bank_statements: [], acc_bank_statement_lines: [], acc_bank_statement_matches: [], acc_bank_month_balances: [], acc_bank_month_locks: [],
      acc_settlement_batches: [], acc_settlement_rows: [], acc_settlement_matches: [], acc_settlement_receipts: [], acc_settlement_payout_batches: [],
      mfg_sales_order_payments: SALES.map((s) => ({ id: s.id, company_id: CO, so_doc_no: `SO-${s.id}`, paid_at: '2026-03-05', amount_sen: s.sen, method: 'transfer', merchant_provider: null, account_sheet: 'Bank transfer', approval_code: null })),
      mfg_sales_orders: SALES.map((s) => ({ doc_no: `SO-${s.id}`, company_id: CO, debtor_name: s.party, status: 'CONFIRMED', salesperson_id: null })),
      sales_invoice_payments: [], sales_invoices: [], staff: [], acc_official_receipts: [],
      journal_entries: [
        ...SALES.map((s) => ({ id: `e-${s.id}`, company_id: CO, je_no: `JE-${s.id}`, source_type: 'SOPAY', source_doc_no: s.id, posted: true, reversed: false })),
        { id: 'e-or', company_id: CO, je_no: 'JE-OR', source_type: 'RCT', source_doc_no: 'OR-5', posted: true, reversed: false },
        { id: 'e-out', company_id: CO, je_no: 'JE-OUT', source_type: 'PV', source_doc_no: 'PV-1', posted: true, reversed: false },
      ],
      journal_entry_lines: SALES.map((x) => ({ id: `l-${x.id}`, journal_entry_id: `e-${x.id}`, company_id: CO, account_code: '310-0020', debit_sen: x.sen, credit_sen: 0 })),
      v_gl_entries: [
        ...SALES.map((s) => gl(`JE-${s.id}`, 'SOPAY', s.id, s.sen, s.party)),
        gl('JE-OR', 'RCT', 'OR-5', 15000, 'RECEIPT CUSTOMER'),
        { ...gl('JE-OUT', 'PV', 'PV-1', 0, 'A SUPPLIER'), credit_sen: 5000 },
      ],
    },
    missing,
    [
      { table: 'acc_bank_statements', column: 'file_hash', name: 'acc_bank_stmt_once' },
      { table: 'acc_settlement_matches', column: 'payment_id', name: 'acc_settlement_payment_once' },
    ],
    ['acc_bank_statements', 'acc_bank_statement_lines', 'acc_bank_statement_matches', 'acc_settlement_batches', 'acc_settlement_rows', 'acc_settlement_matches', 'acc_settlement_receipts'],
  );
  /* The ledger view also reads what a test books: the journal of a line given to another company. */
  const seeded = sb.tables.v_gl_entries!;
  Object.defineProperty(sb.tables, 'v_gl_entries', { get: () => [
    ...seeded,
    ...sb.tables.journal_entries!.filter((e) => String(e.source_type).startsWith('SETTLEFOR')).flatMap((e) => sb.tables.journal_entry_lines!
      .filter((l) => l.journal_entry_id === e.id)
      .map((l) => ({ ...gl(String(e.je_no), String(e.source_type), String(e.source_doc_no), 0, null), ...l, entry_date: e.entry_date, reversed: e.reversed, reversed_by_je: e.reversed_by_je }))),
  ] });
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { name: 'Finance', permissions_set: ['scm.payment_voucher.post'] } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('companies' as never, [{ id: CO, code: '2990', name: '2990 HOME' }] as never);
    await next();
  });
  app.post('/bank/statements', bankUpload as never);
  app.post('/bank/statements/:id/auto-match', bankStatementAutoMatch as never);
  app.post('/bank/lines/match-group', bankLinesMatchGroup as never);
  app.post('/bank/lines/:id/match', bankLineMatch as never);
  app.post('/bank/lines/:id/undo', bankLineUndo as never);
  app.post('/settlement/batches', settlementUpload as never);
  app.get('/settlement/batches/:id', settlementBatchDetail as never);
  app.post('/settlement/rows/:id/confirm', settlementConfirmRow as never);
  app.post('/settlement/rows/:id/unconfirm', settlementRowUnconfirm as never);
  app.post('/settlement/rows/:id/sold-by', settlementRowSoldBy as never);
  app.post('/settlement/rows/:id/ignore', settlementIgnoreRow as never);

  const post = async (path: string, body: Record<string, unknown> = {}) => {
    const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const uploadReport = async (amounts: string[]) => {
    const r = await post('/settlement/batches', {
      acquirerCode: 'HLB', fileName: '00000000017_20260305.CSV', statementMonth: '2026-03',
      content: [
        'MERCHANT NO:,00000000017,,,TRADING NAME:,2990', 'TERMINAL ID:,00000000001',
        'DATE,BATCH,INVOICE/AUTHO,CARD NUMBER,TENURE/CASHOUT*,TRXN AMOUNT,MDR,LATE FEE,MDR FLAT(RM),INTERCHANGE FEE,TRXN NET',
        ...amounts.map((a) => `05-Mar,00001,0000PP,0000-00xx-xxxx-0000-00,DN,${a},0.000000,0.000000,0.00,0,${a}`),
      ].join('\r\n'),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  /** One bank file: the QR credit of 5 March, or any other movement. */
  const uploadBank = async (over: { day?: string; ref?: string; deposit?: string; withdrawal?: string; file?: string } = {}) => {
    const { day = '06-03-2026', ref = 'T 20260305 00000000017 MERCHAN', deposit = '150.00', withdrawal = '', file = 'march.csv' } = over;
    const balance = (Number(deposit || 0) - Number(withdrawal || 0)).toFixed(2);
    const r = await post('/bank/statements', {
      accountCode: '310-0020', fileName: file,
      content: [
        'CURRENT ACCOUNT - 00000000001,', 'Date,Transaction Description,Cheque No.,Ref. No.,Deposit,Withdrawal,Balance',
        '="",="Balance from previous statement",="",="",="",="",="0.00"',
        `="${day}",="${ref.includes('MERCHAN') ? 'CA Credit Advice' : 'Instant Transfer'}",="",="${ref}",="${deposit}",="${withdrawal}",="${balance}"`,
      ].join('\n'),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const lastBankLine = () => Number(sb.tables.acc_bank_statement_lines!.at(-1)!.id);
  const report = async () => {
    const r = (await (await app.request('/settlement/batches/1')).json()) as { batch: Record<string, unknown>; buckets: Record<string, number>; rows: Array<Record<string, any>> };
    return { ...r, rows: r.rows.map((x) => ({ ...x, confirmed_at: x.confirmed_at ?? null }) as Record<string, any>) };
  };
  return { sb, post, uploadReport, uploadBank, lastBankLine, report };
}

const CLOSED_HERE = "This line closed with the bank's credit of 2026/03/06. Undo that match on Bank Recon and it opens again.";

describe('the credit is matched on Bank Recon first', () => {
  test('by hand: the report line closes with it and says which credit; only Bank Recon can undo it', async () => {
    const h = harness();
    await h.uploadReport(['150.00']);
    await h.uploadBank();
    /* The bank comes first: the credit waits, because the report has no sale linked yet. */
    expect(h.sb.tables.acc_bank_statement_lines![0]).toMatchObject({ state: 'OPEN' });
    expect((await h.report()).batch).toMatchObject({ qr_count: 1, qr_gross_sen: 15000, qr_bank: null });

    const matched = await h.post(`/bank/lines/${h.lastBankLine()}/match`, { jeNo: 'JE-a' });
    expect(matched).toMatchObject({ status: 200, body: { status: 'matched', qrLines: { closed: 1, left: [] } } });
    const after = await h.report();
    expect(after.buckets).toMatchObject({ MATCHED: 1, NEEDS_CONFIRM: 0, UNMATCHED: 0 });
    expect(after.batch).toMatchObject({ qr_bank: 'matched' });
    expect(after.rows[0]).toMatchObject({
      bucket: 'MATCHED', posted_je_no: null, closed_by_bank: { booked_on: '2026-03-06' },
      linked: [expect.objectContaining({ doc_no: 'SO-a', customer_name: 'FIRST CUSTOMER', amount_sen: 15000 })],
    });
    expect(after.rows[0]!.confirmed_at).toBeTruthy();

    const refused = await h.post('/settlement/rows/1/unconfirm');
    expect(refused).toMatchObject({ status: 409, body: { error: 'closed_by_bank', message: CLOSED_HERE } });
    expect((await h.report()).rows[0]!.confirmed_at).toBeTruthy();

    const undone = await h.post(`/bank/lines/${h.lastBankLine()}/undo`);
    expect(undone).toMatchObject({ status: 200, body: { status: 'undone', qrLinesReopened: 1 } });
    expect((await h.report()).rows[0]).toMatchObject({ bucket: 'NEEDS_CONFIRM', confirmed_at: null, closed_by_bank: null, linked: [], suggested: [expect.objectContaining({ id: 'a' })] });
    expect(h.sb.tables.acc_settlement_matches).toEqual([]);
    /* And a line a person confirms is theirs to undo, as before. */
    expect(h.sb.tables.acc_bank_statement_lines![0]).toMatchObject({ state: 'OPEN' });
  });

  test("one credit matched by hand to the day's two sales: both lines close", async () => {
    const h = harness();
    await h.uploadReport(['150.00', '200.00']);
    await h.uploadBank({ deposit: '350.00' });
    const matched = await h.post('/bank/lines/match-group', { lineIds: [h.lastBankLine()], jeNos: ['JE-a', 'JE-b'] });
    expect(matched).toMatchObject({ status: 200, body: { qrLines: { closed: 2, left: [] } } });
    expect((await h.report()).rows.map((r) => r.linked[0]!.doc_no)).toEqual(['SO-a', 'SO-b']);
  });

  test('to a receipt: the line is set aside with where the money is, and Put back is refused', async () => {
    const h = harness();
    await h.uploadReport(['150.00']);
    await h.uploadBank();
    const matched = await h.post(`/bank/lines/${h.lastBankLine()}/match`, { jeNo: 'JE-OR' });
    expect(matched.body.qrLines).toEqual({ closed: 1, left: [] });
    const aside = await h.report();
    expect(aside.batch).toMatchObject({ qr_bank: 'matched' });
    expect(aside.rows[0]).toMatchObject({
      bucket: 'IGNORED', confirmed_at: null, closed_by_bank: { booked_on: '2026-03-06' },
      clue: "The bank's credit of 2026/03/06 is matched to OR-5 (JE-OR), not to an Online sale, so there is nothing to link here.",
    });

    expect(await h.post('/settlement/rows/1/ignore', { restore: true })).toMatchObject({ status: 409, body: { error: 'closed_by_bank', message: CLOSED_HERE } });
    expect((await h.report()).rows[0]).toMatchObject({ bucket: 'IGNORED' });

    expect((await h.post(`/bank/lines/${h.lastBankLine()}/undo`)).body).toMatchObject({ qrLinesReopened: 1 });
    expect((await h.report()).rows[0]).toMatchObject({ bucket: 'NEEDS_CONFIRM', closed_by_bank: null });
    /* Set aside by a person, it is theirs to put back, and says nothing of the bank. */
    expect((await h.post('/settlement/rows/1/ignore')).status).toBe(200);
    expect((await h.report()).batch).toMatchObject({ qr_bank: null });
    expect((await h.post('/settlement/rows/1/ignore', { restore: true })).status).toBe(200);
  });

  test('money going out closes nothing and is not asked about', async () => {
    const h = harness();
    await h.uploadReport(['150.00']);
    await h.uploadBank({ ref: 'A SUPPLIER', deposit: '', withdrawal: '50.00' });
    const line = h.sb.tables.acc_bank_statement_lines!.at(-1)!;
    Object.assign(line, { state: 'OPEN', posted_je_no: null });
    h.sb.tables.acc_bank_statement_matches = [];
    expect(await h.post(`/bank/lines/${Number(line.id)}/match`, { jeNo: 'JE-OUT' })).toMatchObject({ status: 200, body: { qrLines: null } });
  });

  test('the closing cannot be read: the match itself still stands, and the reply says so', async () => {
    const h = harness({ acc_settlement_rows: ['not_this'] });
    await h.uploadBank();
    const matched = await h.post(`/bank/lines/${h.lastBankLine()}/match`, { jeNo: 'JE-a' });
    expect(matched).toMatchObject({ status: 200, body: { status: 'matched', qrLines: { error: expect.stringMatching(/not_this/) } } });
    expect(h.sb.tables.acc_bank_statement_lines![0]).toMatchObject({ state: 'POSTED' });
  });
});

describe('lines the bank side had answered before this rule', () => {
  /** As production held them: the credit matched, the report's line still open. */
  const leftOpen = async () => {
    const h = harness();
    await h.uploadReport(['150.00']);
    await h.uploadBank();
    Object.assign(h.sb.tables.acc_bank_statement_lines![0]!, { state: 'POSTED', posted_je_no: 'JE-a' });
    h.sb.tables.acc_bank_statement_matches = [{ id: 1, company_id: CO, bank_line_id: 1, je_no: 'JE-a', amount_sen: 15000, match_reason: 'manual' }];
    expect((await h.report()).rows[0]).toMatchObject({ confirmed_at: null, closed_by_bank: null });
    return h;
  };

  test('the next bank file closes them', async () => {
    const h = await leftOpen();
    const body = await h.uploadBank({ day: '09-03-2026', ref: 'SOMEBODY ELSE', deposit: '12.00', file: 'next.csv' });
    expect(body.qrLines).toEqual({ closed: 1, left: [] });
    expect((await h.report()).rows[0]).toMatchObject({ bucket: 'MATCHED', closed_by_bank: { booked_on: '2026-03-06' } });
  });

  test('so does "Match the obvious ones now"', async () => {
    const h = await leftOpen();
    expect((await h.post('/bank/statements/1/auto-match')).body).toMatchObject({ ok: true, matched: 0, qrLines: { closed: 1, left: [] } });
    expect((await h.report()).rows[0]).toMatchObject({ bucket: 'MATCHED', closed_by_bank: { booked_on: '2026-03-06' } });
  });
});

describe('the report comes in after its credit was matched', () => {
  test('its QR line closes on the way in, and nobody is asked to choose', async () => {
    const h = harness();
    await h.uploadBank();
    expect((await h.post(`/bank/lines/${h.lastBankLine()}/match`, { jeNo: 'JE-a' })).body.qrLines).toEqual({ closed: 0, left: [] });

    const body = await h.uploadReport(['150.00']);
    expect(body).toMatchObject({ rows: 1, qrLines: 1, heldByBank: { closed: 1, left: [] }, buckets: { MATCHED: 0, NEEDS_CONFIRM: 0, UNMATCHED: 0 } });
    expect((await h.report()).rows[0]).toMatchObject({ bucket: 'MATCHED', linked: [expect.objectContaining({ doc_no: 'SO-a' })], closed_by_bank: { booked_on: '2026-03-06' } });
  });

  test('a report whose credit is not matched yet is counted as before', async () => {
    const h = harness();
    await h.uploadBank();
    expect(await h.uploadReport(['150.00'])).toMatchObject({ heldByBank: { closed: 0, left: [] }, buckets: { NEEDS_CONFIRM: 1, UNMATCHED: 0 } });
  });
});

/* The usual order, untouched: a person links the line, the bank's credit follows. */
test('the merchant side first: the report waits for the bank, then both sides are done and the sale still says whose it is', async () => {
  const h = harness();
  await h.uploadReport(['150.00']);
  expect((await h.post('/settlement/rows/1/confirm', { matchReason: 'manual', payments: [{ source: 'SOPAY', id: 'a', docNo: 'SO-a', amountSen: 15000 }] })).status).toBe(200);
  expect((await h.report()).batch).toMatchObject({ qr_bank: 'waiting' });

  expect(await h.uploadBank()).toMatchObject({ autoMatched: 1, qrLines: { closed: 0, left: [] } });
  const after = await h.report();
  expect(after.batch).toMatchObject({ qr_bank: 'matched' });
  expect(after.rows[0]).toMatchObject({ closed_by_bank: null, linked: [expect.objectContaining({ doc_no: 'SO-a', customer_name: 'FIRST CUSTOMER' })] });
  /* Linked by a person, so it is undone here as before. */
  expect((await h.post('/settlement/rows/1/unconfirm')).status).toBe(200);
});

/* Owner 2026-12-21, two QR credits of another company: 「有没有办法我在这个merchant
   recon 界面按就好？」 — one press on the merchant side, and the bank side follows. */
describe("a line that is another company's money", () => {
  const settleFor = (h: ReturnType<typeof harness>, rowId: number) =>
    h.sb.tables.journal_entries!.find((e) => e.source_type === 'SETTLEFOR' && e.source_doc_no === `SETTLEFOR-${rowId}` && !e.reversed)!;
  const heldBy = (h: ReturnType<typeof harness>) =>
    h.sb.tables.acc_bank_statement_matches!.map((m) => [m.je_no, Number(m.amount_sen), m.match_reason]);

  test('the only QR of its day: the credit matches its journal by itself, and holds it until that match is undone', async () => {
    const h = harness();
    await h.uploadReport(['300.00']);
    await h.uploadBank({ deposit: '300.00' });
    expect(h.sb.tables.acc_bank_statement_lines![0]).toMatchObject({ state: 'OPEN' });

    const booked = await h.post('/settlement/rows/1/sold-by', { accountCode: '350-0010' });
    expect(booked).toMatchObject({ status: 200, body: { owedSen: 30000, soldBy: 'NAME OF 350-0010', entryDate: '2026-03-05', bank: { matched: 1, left: [] } } });
    const je = settleFor(h, 1).je_no;
    expect(heldBy(h)).toEqual([[je, 30000, 'qr+report']]);
    expect(h.sb.tables.acc_bank_statement_lines![0]).toMatchObject({ state: 'POSTED', posted_je_no: je });
    const done = await h.report();
    expect(done.batch).toMatchObject({ qr_bank: 'matched' });
    expect(done.rows[0]).toMatchObject({ bucket: 'MATCHED', sold_by_account_code: '350-0010', posted_je_no: je, closed_by_bank: null });

    expect(await h.post('/settlement/rows/1/unconfirm')).toMatchObject({ status: 409, body: { error: 'on_the_bank' } });
    expect(settleFor(h, 1).je_no).toBe(je);

    expect((await h.post(`/bank/lines/${h.lastBankLine()}/undo`)).body).toMatchObject({ status: 'undone', qrLinesReopened: 0 });
    expect((await h.report()).batch).toMatchObject({ qr_bank: 'waiting' });
    expect((await h.post('/settlement/rows/1/unconfirm')).status).toBe(200);
    expect((await h.report()).rows[0]).toMatchObject({ bucket: 'NEEDS_CONFIRM', sold_by_account_code: null, confirmed_at: null });
    expect(settleFor(h, 1)).toBeUndefined();
  });

  test('the report first: the bank file that brings the credit matches it on the way in', async () => {
    const h = harness();
    await h.uploadReport(['300.00']);
    expect(await h.post('/settlement/rows/1/sold-by', { companyId: 1 })).toMatchObject({ status: 200, body: { bank: { matched: 0, left: [] } } });
    expect((await h.report()).batch).toMatchObject({ qr_bank: 'waiting' });
    expect(await h.uploadBank({ deposit: '300.00' })).toMatchObject({ autoMatched: 1 });
    expect(heldBy(h)).toEqual([[settleFor(h, 1).je_no, 30000, 'qr+report']]);
  });

  test("beside this company's own sale: one credit for both waits for the last line, then matches the two entries", async () => {
    const h = harness();
    await h.uploadReport(['150.00', '300.00']);
    await h.uploadBank({ deposit: '450.00' });
    expect((await h.post('/settlement/rows/2/sold-by', { companyId: 1 })).body.bank).toEqual({ matched: 0, jeNos: [], left: [] });
    expect(heldBy(h)).toEqual([]);

    const sale = await h.post('/settlement/rows/1/confirm', { matchReason: 'manual', payments: [{ source: 'SOPAY', id: 'a', docNo: 'SO-a', amountSen: 15000 }] });
    expect(sale).toMatchObject({ status: 200, body: { bank: { matched: 1 } } });
    expect(heldBy(h)).toEqual([['JE-a', 15000, 'qr+report'], [settleFor(h, 2).je_no, 30000, 'qr+report']]);
    expect((await h.report()).batch).toMatchObject({ qr_bank: 'matched' });
  });

  test("matched by hand on Bank Recon: the line still open closes with the company's own sale, never with the other's journal", async () => {
    const h = harness();
    await h.uploadReport(['150.00', '300.00']);
    await h.uploadBank({ deposit: '450.00' });
    await h.post('/settlement/rows/2/sold-by', { accountCode: '350-0010' });
    const other = settleFor(h, 2).je_no;
    const matched = await h.post('/bank/lines/match-group', { lineIds: [h.lastBankLine()], jeNos: ['JE-a', other] });
    expect(matched).toMatchObject({ status: 200, body: { qrLines: { closed: 1, left: [] } } });
    const rows = (await h.report()).rows;
    expect(rows[0]).toMatchObject({ bucket: 'MATCHED', linked: [expect.objectContaining({ doc_no: 'SO-a' })], closed_by_bank: { booked_on: '2026-03-06' } });
    expect(rows[1]).toMatchObject({ posted_je_no: other, linked: [], closed_by_bank: null });
  });
});
