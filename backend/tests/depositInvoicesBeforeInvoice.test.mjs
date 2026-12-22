/* issue-deposit-invoices-before-invoice.mjs's own logic (owner 2026-12-22:
   money received is that month's income, so the payments the start day's
   back-fill skipped on already invoiced orders get their deposit invoices).
   Made-up figures. Pinned: which money qualifies and which orders are left
   alone and why; the plan's id; how each month moves; and what a closing note
   must look like read back. */

import { describe, expect, test } from 'vitest';
import {
  closingNoteProblems, firstInvoice, isClosingEntry, monthMoves, planIdOf, selectBackfill,
} from '../scripts/lib/deposit-invoices-before-invoice.mjs';

const absorbs = (s) => !['CANCELLED', 'DRAFT'].includes(String(s ?? '').toUpperCase());
const notAnOrder = new Set(['DRAFT', 'CANCELLED']);
const pay = (id, so_doc_no, paid_at, amount_sen, method = 'transfer', mirror_of_payment_id = null) => ({ id, so_doc_no, paid_at, amount_sen, method, mirror_of_payment_id });
const si = (id, so_doc_no, invoice_date, total_sen, status = 'SENT', invoice_number = `SI-${id}`) => ({ id, so_doc_no, invoice_number, invoice_date, total_sen, status });

/** One order invoiced on 6 Oct for 4,500.00, paid half on 7 Sep and half on 5 Oct. */
const base = () => ({
  fromDate: '2026-09-01',
  payments: [pay('p1', 'SO-1', '2026-09-07', 225_000), pay('p2', 'SO-1', '2026-10-05', 225_000)],
  orders: [{ doc_no: 'SO-1', status: 'DELIVERED' }],
  invoices: [si('i1', 'SO-1', '2026-10-06', 450_000)],
  depositInvoices: [],
  notes: [],
  postedInvoiceIds: new Set(['i1']),
  notAnOrder,
  absorbs,
});

describe('selectBackfill', () => {
  test('money paid in a month before the first invoice qualifies; money paid in the invoice month does not', () => {
    const { take, skip } = selectBackfill(base());
    expect(skip).toEqual([]);
    expect(take).toEqual([{
      soDocNo: 'SO-1',
      invoice: { id: 'i1', number: 'SI-i1', day: '2026-10-06', totalSen: 450_000 },
      payments: [{ id: 'p1', so_doc_no: 'SO-1', day: '2026-09-07', amount_sen: 225_000, method: 'transfer' }],
      sen: 225_000,
    }]);
  });

  test('AutoCount money, moved money, mirror rows, refunds, money before the start and money with any deposit invoice never qualify', () => {
    const input = base();
    input.payments = [
      pay('ac', 'SO-1', '2026-09-02', 100_00, 'imported'),
      pay('mv', 'SO-1', '2026-09-03', 100_00, 'converted'),
      pay('mi', 'SO-1', '2026-09-04', 100_00, 'transfer', 'other'),
      pay('rf', 'SO-1', '2026-10-07', -100_00),
      pay('old', 'SO-1', '2026-08-31', 100_00),
      pay('had', 'SO-1', '2026-09-06', 100_00),
      pay('gone', 'SO-1', '2026-09-07', 100_00),
      pay('ok', 'SO-1', '2026-09-08', 100_00),
    ];
    input.depositInvoices = [
      { payment_id: 'had', so_doc_no: 'SO-1', status: 'ISSUED', credit_note_id: 'n1' },
      { payment_id: 'gone', so_doc_no: 'SO-1', status: 'CANCELLED', credit_note_id: null },
    ];
    const { take } = selectBackfill(input);
    expect(take.map((o) => o.payments.map((p) => p.id))).toEqual([['ok']]);
  });

  test('the first live invoice decides: by day then number, drafts and cancelled invoices ignored', () => {
    const input = base();
    input.invoices = [
      si('d', 'SO-1', '2026-09-20', 450_000, 'DRAFT'),
      si('c', 'SO-1', '2026-09-25', 450_000, 'CANCELLED'),
      si('b', 'SO-1', '2026-11-02', 150_000, 'SENT', 'SI-B'),
      si('a', 'SO-1', '2026-11-02', 450_000, 'PAID', 'SI-A'),
    ];
    input.postedInvoiceIds = new Set(['a', 'b']);
    expect(firstInvoice(input.invoices, absorbs).id).toBe('a');
    const { take } = selectBackfill(input);
    expect(take[0].invoice).toEqual({ id: 'a', number: 'SI-A', day: '2026-11-02', totalSen: 450_000 });
    expect(take[0].payments.map((p) => p.id)).toEqual(['p1', 'p2']);
  });

  test('an order with no live invoice, or no money before the invoice month, is neither taken nor left', () => {
    const input = base();
    input.payments.push(pay('p3', 'SO-2', '2026-09-10', 100_00), pay('p4', 'SO-3', '2026-10-10', 100_00));
    input.orders.push({ doc_no: 'SO-2', status: 'CONFIRMED' }, { doc_no: 'SO-3', status: 'DELIVERED' });
    input.invoices.push(si('i3', 'SO-3', '2026-10-20', 100_00));
    input.postedInvoiceIds.add('i3');
    const { take, skip } = selectBackfill(input);
    expect(take.map((o) => o.soDocNo)).toEqual(['SO-1']);
    expect(skip).toEqual([]);
  });

  test.each([
    ['a cancelled order', (i) => { i.orders[0].status = 'CANCELLED'; }, 'not a live order (CANCELLED)'],
    ['an order that does not read back', (i) => { i.orders = []; }, 'the order does not read back'],
    ['an open deposit invoice on the order', (i) => { i.depositInvoices.push({ payment_id: 'x', so_doc_no: 'SO-1', status: 'ISSUED', credit_note_id: null }); }, 'a deposit invoice already stands open on it'],
    ['an unposted first invoice', (i) => { i.postedInvoiceIds = new Set(); }, 'its first invoice SI-i1 is not posted'],
    ['a part delivery', (i) => { i.invoices[0].total_sen = 36_00; }, 'its first invoice SI-i1 cannot take it'],
    ['AutoCount money already taken off the invoice', (i) => {
      i.notes.push({ so_doc_no: 'SO-1', sales_invoice_id: 'i1', kind: 'CN', status: 'POSTED', total_sen: 300_000 });
    }, 'its first invoice SI-i1 cannot take it'],
    ['money refunded since', (i) => { i.payments.push(pay('r', 'SO-1', '2026-11-01', -400_000)); }, 'more than the money the order holds now'],
    ['money moved off it before its invoice', (i) => { i.payments.push(pay('m', 'SO-1', '2026-10-06', -10_000, 'converted', 'p9')); }, 'money left it before its invoice (a refund or a move)'],
  ])('leaves %s alone, by name', (_what, change, why) => {
    const input = base();
    change(input);
    const { take, skip } = selectBackfill(input);
    expect(take).toEqual([]);
    expect(skip).toEqual([{ soDocNo: 'SO-1', why, payments: 1, sen: 225_000 }]);
  });

  test('money that left after the invoice does not stop the order: the invoice had closed the deposits by then', () => {
    const input = base();
    input.payments.push(pay('r', 'SO-1', '2026-10-07', -10_000));
    expect(selectBackfill(input).take.map((o) => o.soDocNo)).toEqual(['SO-1']);
  });

  test('a cancelled note on the invoice takes nothing off it, and the invoice may be taken to the last sen', () => {
    const input = base();
    input.notes.push(
      { so_doc_no: 'SO-1', sales_invoice_id: 'i1', kind: 'CN', status: 'CANCELLED', total_sen: 400_000 },
      { so_doc_no: 'SO-1', sales_invoice_id: 'i1', kind: 'CN', status: 'POSTED', total_sen: 225_000 },
    );
    expect(selectBackfill(input).take.map((o) => o.soDocNo)).toEqual(['SO-1']);
  });
});

describe('planIdOf and monthMoves', () => {
  const take = [
    { soDocNo: 'SO-1', invoice: { id: 'i1', number: 'SI-1', day: '2026-10-06', totalSen: 450_000 }, payments: [{ id: 'p1', so_doc_no: 'SO-1', day: '2026-09-07', amount_sen: 225_000 }], sen: 225_000 },
    { soDocNo: 'SO-2', invoice: { id: 'i2', number: 'SI-2', day: '2026-11-18', totalSen: 900_000 },
      payments: [{ id: 'p2', so_doc_no: 'SO-2', day: '2026-09-20', amount_sen: 100_000 }, { id: 'p3', so_doc_no: 'SO-2', day: '2026-10-05', amount_sen: 300_000 }], sen: 400_000 },
  ];

  test('the id is the same whatever the order, and changes with an amount', () => {
    expect(planIdOf([...take].reverse())).toBe(planIdOf(take));
    expect(planIdOf(take)).toMatch(/^[0-9a-f]{12}$/);
    const changed = structuredClone(take);
    changed[0].payments[0].amount_sen += 1;
    expect(planIdOf(changed)).not.toBe(planIdOf(take));
  });

  test('money comes in on its month and off on the first invoice month; the total change is nought', () => {
    const moves = monthMoves(take);
    expect(moves).toEqual([
      { month: '2026-09', addSen: 325_000, offSen: 0, payments: 2, netSen: 325_000 },
      { month: '2026-10', addSen: 300_000, offSen: 225_000, payments: 1, netSen: 75_000 },
      { month: '2026-11', addSen: 0, offSen: 400_000, payments: 0, netSen: -400_000 },
    ]);
    expect(moves.reduce((t, m) => t + m.netSen, 0)).toBe(0);
  });
});

describe('closingNoteProblems', () => {
  const ROLES = { AR: '300-0000', DEPOSIT_INCOME: '509-0000', DEPOSIT_COST: '619-0000', DEPOSIT_COST_ACCRUAL: '410-0080' };
  const payment = { id: 'p1', so_doc_no: 'SO-1', day: '2026-09-07', amount_sen: 225_000 };
  const invoice = { id: 'i1', number: 'SI-1', day: '2026-10-06', totalSen: 450_000 };
  const good = () => ({
    payment,
    invoice,
    roles: ROLES,
    di: { di_number: 'XX-DI-2609-301', party_code: '300-C002', cost_sen: 76_500, credit_note_id: 'n1' },
    note: {
      id: 'n1', note_number: 'XX-CN-2610-090', kind: 'CN', status: 'POSTED', source_doc_no: 'XX-DI-2609-301', sales_invoice_id: 'i1',
      so_doc_no: 'SO-1', note_date: '2026-10-06', total_sen: 225_000, party_code: '300-C002', je_no: 'JE-9',
    },
    entries: [{ id: 'e9', je_no: 'JE-9', posted: true, reversed: false, source_type: 'CN', source_doc_no: 'XX-CN-2610-090', entry_date: '2026-10-06' }],
    lines: [
      { journal_entry_id: 'e9', account_code: '509-0000', debit_sen: 225_000, credit_sen: 0, party_code: null },
      { journal_entry_id: 'e9', account_code: '300-0000', debit_sen: 0, credit_sen: 225_000, party_code: '300-C002' },
      { journal_entry_id: 'e9', account_code: '410-0080', debit_sen: 76_500, credit_sen: 0, party_code: null },
      { journal_entry_id: 'e9', account_code: '619-0000', debit_sen: 0, credit_sen: 76_500, party_code: null },
    ],
  });

  test('a note closing the deposit at the first invoice, with its cost released, is right', () => {
    expect(closingNoteProblems(good())).toEqual([]);
  });

  test('without a cost the note is two lines', () => {
    const c = good();
    c.di.cost_sen = 0;
    c.lines = c.lines.slice(0, 2);
    expect(closingNoteProblems(c)).toEqual([]);
    expect(isClosingEntry(good().lines.slice(0, 2), { amount: 225_000, cost: 76_500, partyCode: '300-C002', roles: ROLES })).toBe(false);
  });

  test.each([
    ['not closed', (c) => { c.di.credit_note_id = null; }, /is not closed by a note/],
    ['not read back', (c) => { c.note = null; }, /closing note does not read back/],
    ['on another invoice', (c) => { c.note.sales_invoice_id = 'i2'; }, /is not on SI-1/],
    ['dated the money\'s day', (c) => { c.note.note_date = '2026-09-07'; }, /is dated 2026-09-07, not 2026-10-06/],
    ['for another amount', (c) => { c.note.total_sen = 1; }, /not the deposit's amount/],
    ['left a draft', (c) => { c.note.status = 'DRAFT'; }, /is DRAFT/],
    ['on another party', (c) => { c.note.party_code = '300-C999'; }, /not on the deposit invoice's party/],
    ['without its entry', (c) => { c.entries = []; }, /reads back 0 times/],
    ['with its entry reversed', (c) => { c.entries[0].reversed = true; }, /not a posted, standing entry/],
    ['with the cost not released', (c) => { c.lines = c.lines.slice(0, 2); }, /for its cost/],
    ['naming another deposit invoice', (c) => { c.note.source_doc_no = 'XX-DI-2609-302'; }, /names XX-DI-2609-302/],
  ])('a note %s is wrong', (_what, change, problem) => {
    const c = good();
    change(c);
    expect(closingNoteProblems(c).join(' | ')).toMatch(problem);
  });
});
