// What this file pins — a merchant report's DuitNow QR line closes by itself once
// the bank's credit for that money is matched (owner 2026-12-15: 「做」). Matched
// on Bank Recon first, the sale is never offered to the line again, so the line
// used to stay open for good. Now:
//   • it is linked to the sale the credit is matched to, or set aside when the
//     credit is matched to a receipt, and remembers which credit closed it;
//   • only when one report and one matched credit are each the other's only
//     answer, and the money agrees to the sen; anything else stays a person's;
//   • nothing is posted, a line somebody set aside is never touched, and undoing
//     the bank side opens exactly the lines it closed.

import { describe, it, expect } from 'vitest';
import { fakeSb, type Row } from '../scm/lib/fake-postgrest';
import { closeQrLinesHeldByBank, closedByBankRefusal, creditDaysOf, reopenQrLinesOf } from './qr-lines-follow-bank';

const CO = 2;
const MERCHANT_THEN_DAY = '00000000017 MERCHAN T 20260305';
const DAY_THEN_MERCHANT = 'T 20260305 00000000017 MERCHAN';

const line = (id: number, grossSen: number, over: Row = {}): Row => ({
  id, batch_id: 10, company_id: CO, acquirer_code: 'HLB', line_no: id, txn_date: '2026-03-05', ref: null,
  gross_sen: grossSen, fee_sen: 0, net_sen: grossSen, bucket: 'UNMATCHED', match_reason: null, confirmed_at: null, confirmed_by: null,
  posted_je_no: null, notes: 'no Online payment near the day', channel: 'QR', matched_with_row_id: null, not_this: [], closed_by_bank_line_id: null, ...over,
});
const report = (over: Row = {}): Row => ({
  id: 10, company_id: CO, acquirer_code: 'HLB', file_name: '00000000017_20260305.CSV', period_from: '2026-03-05', period_to: '2026-03-05',
  gross_sen: 0, fee_sen: 0, net_sen: 0, stated_net_sen: null, adjustment_sen: 0, ...over,
});
const credit = (amountSen: number, over: Row = {}): Row => ({
  id: 900, company_id: CO, statement_id: 1, booked_on: '2026-03-06', description: 'CA Credit Advice', reference: MERCHANT_THEN_DAY,
  amount_sen: amountSen, state: 'POSTED', posted_je_no: 'JE-1', ...over,
});
const sale = (id: string, amountSen: number, over: { payment?: Row; entry?: Row } = {}) => ({
  payment: { id, company_id: CO, so_doc_no: `SO-${id}`, paid_at: '2026-03-05', amount_sen: amountSen, method: 'transfer', merchant_provider: null, account_sheet: 'Bank transfer', ...over.payment } as Row,
  entry: { id: `entry-${id}`, company_id: CO, je_no: `JE-${id}`, source_type: 'SOPAY', source_doc_no: id, posted: true, reversed: false, ...over.entry } as Row,
});
const entry = (jeNo: string, sourceType: string, docNo: string | null): Row => ({
  id: `entry-${jeNo}`, company_id: CO, je_no: jeNo, source_type: sourceType, source_doc_no: docNo, posted: true, reversed: false,
});
const match = (id: number, jeNo: string, amountSen: number, over: Row = {}): Row => ({
  id, company_id: CO, bank_line_id: 900, je_no: jeNo, amount_sen: amountSen, match_reason: 'manual', ...over,
});

const world = (tables: Record<string, Row[]>, missing: Record<string, string[]> = {}) => fakeSb(
  {
    accounts: [], acc_account_roles: [], acc_company_acquirers: [], acc_acquirer_config: [],
    acc_acquirers: [{
      company_id: CO, code: 'HLB', display_name: 'HLB', transit_account_code: '326-0040', fee_account_code: '900-T009', bank_account_code: '310-0020',
      statement_format: 'CSV', has_unique_ref: true, fee_method: 'stated', date_tolerance_days: 7, column_map: null, is_active: true,
    }],
    acc_bank_recognition_rules: [{
      acquirer_code: 'HLB', pattern: 'CA Credit Advice', match_field: 'both', trading_date_pattern: 'T\\s+(\\d{8})(?!\\d)',
      merchant_pattern: '(\\d{9,})\\s+MERCHAN', sort_order: 1, is_active: true,
    }],
    acc_settlement_batches: [report()], acc_settlement_rows: [], acc_settlement_matches: [], acc_settlement_receipts: [],
    acc_bank_statement_lines: [], acc_bank_statement_matches: [],
    mfg_sales_order_payments: [], sales_invoice_payments: [], sales_invoices: [], mfg_sales_orders: [],
    journal_entries: [], journal_entry_lines: [],
    ...tables,
  },
  missing,
  [{ table: 'acc_settlement_matches', column: 'payment_id', name: 'acc_settlement_payment_once' }],
  ['acc_settlement_rows', 'acc_settlement_matches'],
);

type Sale = ReturnType<typeof sale>;
const heldWorld = (lines: Row[], sales: Sale[], others: Array<{ entry: Row; amountSen: number }> = [], over: Record<string, Row[]> = {}) => world({
  acc_settlement_rows: lines,
  acc_bank_statement_lines: [credit(lines.reduce((s, l) => s + Number(l.gross_sen), 0))],
  acc_bank_statement_matches: [
    ...sales.map((s, i) => match(i + 1, String(s.entry.je_no), Number(s.payment.amount_sen))),
    ...others.map((o, i) => match(100 + i, String(o.entry.je_no), o.amountSen)),
  ],
  mfg_sales_order_payments: sales.map((s) => s.payment),
  journal_entries: [...sales.map((s) => s.entry), ...others.map((o) => o.entry)],
  ...over,
});
type World = ReturnType<typeof world>;

const rowOf = (sb: World, id: number): Row => sb.tables.acc_settlement_rows!.find((r) => r.id === id)!;
const linksOf = (sb: World): Array<[number, string]> =>
  sb.tables.acc_settlement_matches!.map((m): [number, string] => [Number(m.settlement_row_id), String(m.payment_id)]).sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
const closed = async (sb: World) => {
  const r = await closeQrLinesHeldByBank(sb, CO, 'Finance');
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<typeof r, { ok: true }>;
};
const leavesAlone = async (sb: World) => {
  const before = JSON.stringify(sb.tables.acc_settlement_rows);
  expect(await closed(sb)).toEqual({ ok: true, linked: [], aside: [], left: [] });
  expect(JSON.stringify(sb.tables.acc_settlement_rows)).toBe(before);
  expect(sb.tables.acc_settlement_matches).toEqual([]);
};

describe('the credit is matched to the sale: the line is linked to it', () => {
  it.each([MERCHANT_THEN_DAY, DAY_THEN_MERCHANT])('"%s": linked to that sale, remembers the credit, and posts nothing', async (reference) => {
    const sb = heldWorld([line(17, 15000)], [sale('a', 15000)]);
    sb.tables.acc_bank_statement_lines![0]!.reference = reference;
    expect(await closed(sb)).toMatchObject({ linked: [17], aside: [], left: [] });
    expect(rowOf(sb, 17)).toMatchObject({ bucket: 'MATCHED', match_reason: 'amount+date', confirmed_by: 'Finance', posted_je_no: null, closed_by_bank_line_id: 900 });
    expect(rowOf(sb, 17).confirmed_at).toBeTruthy();
    expect(sb.tables.acc_settlement_matches).toEqual([expect.objectContaining({ settlement_row_id: 17, payment_source: 'SOPAY', payment_id: 'a', doc_no: 'SO-a', amount_sen: 15000 })]);
    expect(sb.tables.journal_entries).toHaveLength(1);
  });

  it("an invoice's payment is linked under the invoice's own number", async () => {
    const sb = heldWorld([line(17, 15000)], [], [{ entry: entry('JE-9', 'SIPAY', 'inv-pay'), amountSen: 15000 }], {
      sales_invoice_payments: [{ id: 'inv-pay', company_id: CO, sales_invoice_id: 'inv', amount_sen: 15000, method: 'transfer', merchant_provider: null }],
      sales_invoices: [{ id: 'inv', company_id: CO, invoice_number: 'INV-1' }],
    });
    expect(await closed(sb)).toMatchObject({ linked: [17] });
    expect(sb.tables.acc_settlement_matches).toEqual([expect.objectContaining({ payment_source: 'SIPAY', payment_id: 'inv-pay', doc_no: 'INV-1' })]);
  });

  it('a sale late the evening before: the bank names the day the report file is named for, not the day of its line', async () => {
    const sb = heldWorld([line(17, 15000, { txn_date: '2026-03-04' })], [sale('a', 15000)], [], {
      acc_settlement_batches: [report({ period_from: '2026-03-04', period_to: '2026-03-04' })],
    });
    expect(await closed(sb)).toMatchObject({ linked: [17] });
  });

  it('two reports of one day: each closes with the credit of its own amount', async () => {
    const sb = heldWorld([line(17, 15000), line(30, 20000, { batch_id: 11 })], [], [], {
      acc_settlement_batches: [report(), report({ id: 11, file_name: '00000000018_20260305.CSV' })],
      acc_bank_statement_lines: [credit(15000), credit(20000, { id: 901 })],
      acc_bank_statement_matches: [match(1, 'JE-a', 15000), match(2, 'JE-b', 20000, { bank_line_id: 901 })],
      mfg_sales_order_payments: [sale('a', 15000).payment, sale('b', 20000).payment],
      journal_entries: [sale('a', 15000).entry, sale('b', 20000).entry],
    });
    expect((await closed(sb)).linked.sort()).toEqual([17, 30]);
    expect(linksOf(sb)).toEqual([[17, 'a'], [30, 'b']]);
    expect([rowOf(sb, 17).closed_by_bank_line_id, rowOf(sb, 30).closed_by_bank_line_id]).toEqual([900, 901]);
  });

  it('two equal lines and two equal sales: one each, and the line that turned one down gets the other', async () => {
    const sb = heldWorld([line(17, 10000), line(18, 10000, { not_this: ['SOPAY:b'] })], [sale('a', 10000), sale('b', 10000)]);
    expect((await closed(sb)).linked.sort()).toEqual([17, 18]);
    expect(linksOf(sb)).toEqual([[17, 'b'], [18, 'a']]);
  });

  it('one QR paid two sales: the line holds both', async () => {
    const sb = heldWorld([line(17, 15000)], [sale('a', 10000), sale('b', 5000)]);
    expect(await closed(sb)).toMatchObject({ linked: [17] });
    expect(linksOf(sb)).toEqual([[17, 'a'], [17, 'b']]);
  });

  it('two QRs paid one sale, beside a plain one: the two close together', async () => {
    const sb = heldWorld([line(17, 2500), line(18, 10000), line(19, 5000)], [sale('a', 2500), sale('b', 15000)]);
    expect((await closed(sb)).linked.sort()).toEqual([17, 18, 19]);
    expect(linksOf(sb)).toEqual([[17, 'a'], [18, 'b']]);
    expect(rowOf(sb, 19)).toMatchObject({ bucket: 'MATCHED', matched_with_row_id: 18, closed_by_bank_line_id: 900 });
  });

  it('a line somebody linked already keeps its sale; the last one takes what is left', async () => {
    const sb = heldWorld([line(17, 10000, { bucket: 'MATCHED', confirmed_at: '2026-03-07T01:00:00Z' }), line(18, 5000)], [sale('a', 10000), sale('b', 5000)], [], {
      acc_settlement_matches: [{ id: 1, company_id: CO, settlement_row_id: 17, payment_source: 'SOPAY', payment_id: 'a', doc_no: 'SO-a', amount_sen: 10000 }],
    });
    expect(await closed(sb)).toMatchObject({ linked: [18] });
    expect(linksOf(sb)).toEqual([[17, 'a'], [18, 'b']]);
    expect(rowOf(sb, 17).closed_by_bank_line_id).toBeNull();
  });
});

describe('the credit is matched to money recorded apart: the line is set aside, and says where the money is', () => {
  it.each([
    ['an official receipt', entry('JE-9', 'RCT', 'OR-5'), 'OR-5 (JE-9)'],
    ["another debtor's receipt", entry('JE-9', 'ODR', 'ODR-5'), 'ODR-5 (JE-9)'],
    ['a journal', entry('JE-9', 'MANUAL', null), 'JE-9'],
    ['card payments the credit took in', entry('JE-9', 'SETTLECARD', 'SETTLECARD-900-1'), 'JE-9'],
  ])('%s', async (_what, e, named) => {
    const sb = heldWorld([line(17, 15000)], [], [{ entry: e, amountSen: 15000 }]);
    expect(await closed(sb)).toMatchObject({ linked: [], aside: [17], left: [] });
    expect(rowOf(sb, 17)).toMatchObject({
      bucket: 'IGNORED', confirmed_at: null, closed_by_bank_line_id: 900,
      notes: `The bank's credit of 2026/03/06 is matched to ${named}, not to an Online sale, so there is nothing to link here.`,
    });
    expect(sb.tables.acc_settlement_matches).toEqual([]);
  });

  it('a sale and a receipt in one credit: the sale is linked, the rest is set aside', async () => {
    const sb = heldWorld([line(17, 10000), line(18, 5000)], [sale('a', 10000)], [{ entry: entry('JE-9', 'RCT', 'OR-5'), amountSen: 5000 }]);
    expect(await closed(sb)).toMatchObject({ linked: [17], aside: [18] });
    expect(linksOf(sb)).toEqual([[17, 'a']]);
  });

  it("the receipt's line set aside by hand already: the sale's line still closes", async () => {
    const sb = heldWorld([line(17, 10000), line(18, 5000, { bucket: 'IGNORED', notes: 'by hand' })], [sale('a', 10000)], [{ entry: entry('JE-9', 'RCT', 'OR-5'), amountSen: 5000 }]);
    expect(await closed(sb)).toMatchObject({ linked: [17], aside: [] });
    expect(rowOf(sb, 18)).toMatchObject({ bucket: 'IGNORED', notes: 'by hand', closed_by_bank_line_id: null });
  });
});

describe('left for a person', () => {
  it('the credit is not matched yet', async () => {
    const sb = heldWorld([line(17, 15000)], [sale('a', 15000)]);
    Object.assign(sb.tables.acc_bank_statement_lines![0]!, { state: 'OPEN', posted_je_no: null });
    await leavesAlone(sb);
  });

  it('the bank names no day, another day, or another amount', async () => {
    for (const over of [{ reference: '00000000017 MERCHAN' }, { reference: 'T 20260306 00000000017 MERCHAN' }, { amount_sen: 15001 }]) {
      const sb = heldWorld([line(17, 15000)], [sale('a', 15000)]);
      Object.assign(sb.tables.acc_bank_statement_lines![0]!, over);
      await leavesAlone(sb);
    }
  });

  it('two reports of the day for that amount, even when one of them is finished', async () => {
    const sb = heldWorld([line(17, 15000), line(30, 15000, { batch_id: 11, bucket: 'MATCHED', confirmed_at: '2026-03-07T01:00:00Z' })], [sale('a', 15000)], [], {
      acc_settlement_batches: [report(), report({ id: 11, file_name: '00000000018_20260305.CSV' })],
      acc_bank_statement_lines: [credit(15000)],
    });
    await leavesAlone(sb);
  });

  it('two credits of the day for that amount, even when the other is still open', async () => {
    const sb = heldWorld([line(17, 15000)], [sale('a', 15000)]);
    sb.tables.acc_bank_statement_lines!.push(credit(15000, { id: 901, state: 'OPEN', posted_je_no: null }));
    await leavesAlone(sb);
  });

  it("the credit was booked as the merchant's card payout", async () => {
    await leavesAlone(heldWorld([line(17, 15000)], [], [{ entry: entry('JE-9', 'SETTLEBANK', 'SETTLEBANK-10-1'), amountSen: 15000 }]));
  });

  it('the entry it is matched to was reversed', async () => {
    await leavesAlone(heldWorld([line(17, 15000)], [sale('a', 15000, { entry: { reversed: true } })]));
  });

  it("the sale's amount was corrected since, and the two no longer agree", async () => {
    await leavesAlone(heldWorld([line(17, 15000)], [sale('a', 15000, { payment: { amount_sen: 14000 } })]));
  });

  it('the credit was matched by hand to an entry of another amount', async () => {
    const sb = heldWorld([line(17, 10000, { bucket: 'MATCHED', confirmed_at: '2026-03-07T01:00:00Z' }), line(18, 5000)], [sale('b', 5000)], [], {
      acc_settlement_matches: [{ id: 1, company_id: CO, settlement_row_id: 17, payment_source: 'SOPAY', payment_id: 'x', doc_no: 'SO-x', amount_sen: 10000 }],
    });
    sb.tables.acc_bank_statement_matches![0]!.amount_sen = 15000;
    expect(await closed(sb)).toEqual({ ok: true, linked: [], aside: [], left: [] });
    expect(rowOf(sb, 18)).toMatchObject({ bucket: 'UNMATCHED', closed_by_bank_line_id: null });
  });

  it('a sale and a receipt in one credit that no line equals: which QR was whose is not known', async () => {
    await leavesAlone(heldWorld([line(17, 7500), line(18, 7500)], [sale('a', 10000)], [{ entry: entry('JE-9', 'RCT', 'OR-5'), amountSen: 5000 }]));
  });

  it('a line whose own confirm stopped half way, still holding another sale', async () => {
    const sb = heldWorld([line(17, 15000)], [sale('a', 15000)], [], {
      acc_settlement_matches: [{ id: 1, company_id: CO, settlement_row_id: 17, payment_source: 'SOPAY', payment_id: 'x', doc_no: 'SO-x', amount_sen: 15000 }],
    });
    expect(await closed(sb)).toEqual({ ok: true, linked: [], aside: [], left: [] });
    expect(rowOf(sb, 17)).toMatchObject({ bucket: 'UNMATCHED', confirmed_at: null, closed_by_bank_line_id: null });
  });

  it('a person said the line is not that sale', async () => {
    await leavesAlone(heldWorld([line(17, 15000, { not_this: ['SOPAY:a'] })], [sale('a', 15000)]));
  });

  it('the sale is linked to another line already', async () => {
    const sb = heldWorld([line(17, 15000)], [sale('a', 15000)], [], {
      acc_settlement_matches: [{ id: 1, company_id: CO, settlement_row_id: 5, payment_source: 'SOPAY', payment_id: 'a', doc_no: 'SO-a', amount_sen: 15000 }],
    });
    expect(await closed(sb)).toEqual({ ok: true, linked: [], aside: [], left: [] });
    expect(rowOf(sb, 17)).toMatchObject({ bucket: 'UNMATCHED', closed_by_bank_line_id: null });
  });

  it('a line somebody set aside, and a card line, are never touched', async () => {
    await leavesAlone(heldWorld([line(17, 15000, { bucket: 'IGNORED' })], [sale('a', 15000)]));
    await leavesAlone(heldWorld([line(17, 15000, { channel: null })], [sale('a', 15000)]));
  });

  it("another company's credit, and another company's report", async () => {
    const credits = heldWorld([line(17, 15000)], [sale('a', 15000)]);
    credits.tables.acc_bank_statement_lines![0]!.company_id = 1;
    await leavesAlone(credits);
    const reports = heldWorld([line(17, 15000)], [sale('a', 15000)]);
    reports.tables.acc_settlement_rows![0]!.company_id = 1;
    await leavesAlone(reports);
  });
});

describe('what could not be done is said, and tried again', () => {
  it('a sale keyed as card money is refused by the confirm, named, and closes once it is put right', async () => {
    const sb = heldWorld([line(17, 15000)], [sale('a', 15000, { payment: { method: 'merchant' } })]);
    const first = await closed(sb);
    expect(first.linked).toEqual([]);
    expect(first.left.join(' ')).toMatch(/line 17 \(RM 150\.00\) of 00000000017_20260305\.CSV: SO-a is keyed as a card payment/);
    expect(rowOf(sb, 17)).toMatchObject({ bucket: 'UNMATCHED', confirmed_at: null });

    sb.tables.mfg_sales_order_payments![0]!.method = 'transfer';
    expect(await closed(sb)).toMatchObject({ linked: [17], left: [] });
  });

  it("the sale's line refused while the receipt's is set aside: the next run still closes it", async () => {
    const sb = heldWorld([line(17, 10000), line(18, 5000)], [sale('a', 10000, { payment: { method: 'merchant' } })], [{ entry: entry('JE-9', 'RCT', 'OR-5'), amountSen: 5000 }]);
    expect(await closed(sb)).toMatchObject({ linked: [], aside: [18] });
    sb.tables.mfg_sales_order_payments![0]!.method = 'transfer';
    expect(await closed(sb)).toMatchObject({ linked: [17], aside: [], left: [] });
  });

  it('a read that fails is said, never taken for "nothing to close"', async () => {
    const sb = world({ acc_settlement_rows: [line(17, 15000)] }, { acc_bank_statement_lines: ['booked_on'] });
    expect(await closeQrLinesHeldByBank(sb, CO, null)).toMatchObject({ ok: false, reason: expect.stringMatching(/bank lines: .*booked_on/) });
  });
});

describe("undoing the bank's match", () => {
  it('opens the lines that credit closed, and only those; pressed again, nothing is left to open', async () => {
    const sb = heldWorld([line(17, 10000), line(18, 5000), line(19, 700, { bucket: 'MATCHED', confirmed_at: '2026-03-07T01:00:00Z' })], [sale('a', 10000), sale('c', 700)], [{ entry: entry('JE-9', 'RCT', 'OR-5'), amountSen: 5000 }], {
      acc_settlement_matches: [{ id: 1, company_id: CO, settlement_row_id: 19, payment_source: 'SOPAY', payment_id: 'c', doc_no: 'SO-c', amount_sen: 700 }],
    });
    expect(await closed(sb)).toMatchObject({ linked: [17], aside: [18] });

    expect(await reopenQrLinesOf(sb, CO, [900])).toEqual({ ok: true, reopened: 2 });
    for (const id of [17, 18]) {
      expect(rowOf(sb, id)).toMatchObject({ bucket: 'NEEDS_CONFIRM', confirmed_at: null, confirmed_by: null, match_reason: null, matched_with_row_id: null, notes: null, closed_by_bank_line_id: null });
    }
    expect(linksOf(sb)).toEqual([[19, 'c']]);
    expect(rowOf(sb, 19).confirmed_at).toBeTruthy();
    expect(await reopenQrLinesOf(sb, CO, [900])).toEqual({ ok: true, reopened: 0 });
  });

  it("another company's Undo reaches nothing", async () => {
    const sb = heldWorld([line(17, 15000)], [sale('a', 15000)]);
    await closed(sb);
    expect(await reopenQrLinesOf(sb, 1, [900])).toEqual({ ok: true, reopened: 0 });
    expect(rowOf(sb, 17).closed_by_bank_line_id).toBe(900);
  });

  it('Merchant Recon is told why it may not open such a line, and nothing about any other', async () => {
    const sb = heldWorld([line(17, 15000)], [sale('a', 15000)]);
    expect(await closedByBankRefusal(sb, CO, 17)).toEqual({ ok: true, message: null });
    await closed(sb);
    expect(await closedByBankRefusal(sb, CO, 17)).toEqual({
      ok: true, message: "This line closed with the bank's credit of 2026/03/06. Undo that match on Bank Recon and it opens again.",
    });
    expect(await creditDaysOf(sb, CO, [900])).toEqual({ ok: true, days: new Map([[900, '2026-03-06']]) });
  });
});
