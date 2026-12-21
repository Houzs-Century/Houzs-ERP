/* correct-sales-and-purchase-months.mjs's own rules (owner 2026-12-21, 「一起修」).
   Made-up figures. Pinned: what each step takes and what it leaves for a person,
   the plan's id, and what each corrected paper must look like read back. */

import { describe, expect, test } from 'vitest';
import {
  billProblems, billsToBook, halfDone, invoiceProblems, invoicesToMove, movedMoney, movedMoneyProblems, planId, shareOf,
} from '../scripts/lib/month-corrections.mjs';

const ROLES = {
  AR: 'AR', AP: 'AP', AP_OTHER: 'AP2', DEPOSIT_INCOME: 'DEP', DEPOSIT_COST: 'COS', DEPOSIT_COST_ACCRUAL: 'ACC',
  AUTOCOUNT_DEPOSIT_SALES: 'ACSALES', AUTOCOUNT_DEPOSIT_COST: 'ACCOS',
};

describe('planId and shareOf', () => {
  const items = [{ key: 'a', doc: 'A', month: '2026-11' }, { key: 'b', doc: 'B', month: '2026-12' }, { key: 'c', doc: 'C', month: '2026-11' }];

  test('the id is the same in any order, and another for another step, company or item', () => {
    const id = planId('invoice-dates', 1, items);
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect(planId('invoice-dates', 1, [...items].reverse())).toBe(id);
    expect(new Set([id, planId('sales-invoices', 1, items), planId('invoice-dates', 2, items), planId('invoice-dates', 1, items.slice(1))]).size).toBe(4);
  });

  test('a run leaves out what SKIP names, then takes the months asked for, then the first LIMIT', () => {
    expect(shareOf(items, { skip: new Set(), months: null, limit: null })).toEqual({ take: items, skipped: [], waiting: 0 });
    expect(shareOf(items, { skip: new Set(['A', 'Z']), months: null, limit: 1 })).toEqual({ take: [items[1]], skipped: ['A'], waiting: 1 });
    expect(shareOf(items, { skip: new Set(), months: new Set(['2026-11']), limit: 5 }).take.map((i) => i.doc)).toEqual(['A', 'C']);
  });
});

describe('moved-money', () => {
  const move = (extra = {}) => ({ kind: 'convert', paymentId: 'new-1', pvId: null, doc: 'SO-1', to: 'SO-2', amountSen: 300_00, notedSen: 0, day: '2026-11-05', cancelled: false, ...extra });
  const deposits = [
    { di_number: 'DI-1', so_doc_no: 'SO-1', payment_id: 'p1', invoice_date: '2026-11-01', amount_sen: 500_00, taken_sen: 0 },
    { di_number: 'DI-2', so_doc_no: 'SO-1', payment_id: 'p2', invoice_date: '2026-11-03', amount_sen: 200_00, taken_sen: 0 },
  ];
  const payments = [
    { id: 'p1', so_doc_no: 'SO-1', method: 'cash', amount_sen: 500_00 },
    { id: 'p2', so_doc_no: 'SO-1', method: 'merchant', amount_sen: 200_00 },
    { id: 'out-1', so_doc_no: 'SO-1', method: 'converted', amount_sen: -300_00 },
  ];

  test('money that left an order whose deposit invoices still stand for it is taken, on the day given', () => {
    const { items, left } = movedMoney({ takers: [move()], deposits, payments });
    expect(left).toEqual([]);
    expect(items).toEqual([expect.objectContaining({ kind: 'convert', doc: 'SO-1', to: 'SO-2', amountSen: 300_00, day: '2026-11-05', lane: 'SO-1', month: '2026-11' })]);
  });

  test("AutoCount's money and a payment that never had a deposit invoice are not the deposit invoices' money", () => {
    const more = [...payments, { id: 'ac', so_doc_no: 'SO-1', method: 'imported', amount_sen: 900_00 }, { id: 'late', so_doc_no: 'SO-1', method: 'cash', amount_sen: 70_00 }];
    expect(movedMoney({ takers: [move()], deposits, payments: more }).items).toHaveLength(1);
  });

  test('a note that is not this money\'s, or a deposit invoice that does not stand above the money by exactly what left it, leaves the order to a person', () => {
    const taken = [{ ...deposits[0], taken_sen: 300_00 }, deposits[1]];
    for (const p of [{ takers: [move()], deposits: taken, payments }, { takers: [move({ amountSen: 299_00 })], deposits, payments }]) {
      const { items, left } = movedMoney(p);
      expect(items).toEqual([]);
      expect(left).toEqual([{ doc: 'SO-1', why: expect.stringContaining('exactly what left it') }]);
    }
  });

  test('money its notes answer for in part only is taken for the rest, and reads back right once they add up to all of it', () => {
    const inPart = [{ ...deposits[0], taken_sen: 100_00 }, deposits[1]];
    const { items, left } = movedMoney({ takers: [move({ notedSen: 100_00 })], deposits: inPart, payments });
    expect(left).toEqual([]);
    expect(items).toEqual([expect.objectContaining({ doc: 'SO-1', amountSen: 300_00, notedSen: 100_00 })]);
    const problems = (sens) => movedMoneyProblems(items[0], {
      notes: sens.map((total_sen, i) => ({ kind: 'CN', note_number: `CN-${i}`, source_doc_no: 'DI-1', converted_payment_id: 'new-1', note_date: '2026-11-05', total_sen, status: 'POSTED' })),
      deposits: [], entries: [], lines: [], roles: ROLES,
    }).filter((p) => p.includes('add up'));
    expect(problems([100_00])).toHaveLength(1);
    expect(problems([100_00, 200_00])).toEqual([]);
  });

  test('money that was no deposit invoice\'s on the day it left, and a cancelled refund still on the order, are left to a person', () => {
    const why = (takers, dis) => {
      const { items, left } = movedMoney({ takers, deposits: dis, payments });
      expect(items).toEqual([]);
      return left.map((l) => l.why);
    };
    expect(why([move({ day: '2026-10-31' })], deposits)).toEqual([expect.stringContaining('of the day its money left')]);
    expect(why([move()], [{ ...deposits[0], invoice_date: '2026-11-08' }, deposits[1]])).toEqual([expect.stringContaining('of the day its money left')]);
    expect(why([move({ kind: 'refund', pvId: 'pv-1', to: 'PV-1', cancelled: true })], deposits)).toEqual([expect.stringContaining('cancelled refund')]);
  });

  test('a move and a refund on one order are both taken when they add up, and one without a day takes neither', () => {
    const both = [...payments, { id: 'out-2', so_doc_no: 'SO-1', method: 'converted', amount_sen: -100_00 }];
    const refund = move({ kind: 'refund', paymentId: 'out-2', pvId: 'pv-1', to: 'PV-1', amountSen: 100_00, day: '2026-11-02' });
    expect(movedMoney({ takers: [move(), refund], deposits, payments: both }).items.map((i) => [i.kind, i.day])).toEqual([['refund', '2026-11-02'], ['convert', '2026-11-05']]);
    expect(movedMoney({ takers: [move(), { ...refund, day: null }], deposits, payments: both })).toEqual({ items: [], left: [{ doc: 'SO-1', why: expect.stringContaining('day') }] });
  });
});

describe('invoice-dates', () => {
  const row = (extra = {}) => ({
    invoice_number: 'SI-1', so_doc_no: 'SO-1', invoice_date: '2026-12-10', total_sen: 900_00, charged: true, other_live: 0, ac_note_sen: 0, ac_rule_sen: 0,
    do_date: '2026-11-20', customer_delivery_date: '2026-11-21', delivered_at: null, customer_delivered_date: null, ...extra,
  });
  const gift = row({ charged: false, do_date: '2026-12-10', customer_delivery_date: '2026-12-10' });
  const books = { today: '2026-12-21', booksStart: '2026-09-01' };

  test('an invoice a free gift moved into a later month goes back to the day its charged goods went out', () => {
    const { items, left } = invoicesToMove([row(), gift], books);
    expect(left).toEqual([]);
    expect(items).toEqual([expect.objectContaining({ kind: 'move', doc: 'SI-1', soDocNo: 'SO-1', from: '2026-12-10', to: '2026-11-21', totalSen: 900_00, month: '2026-11', lane: 'SO-1' })]);
  });

  test('one whose later goods charge money, or whose day is in the same month, stays', () => {
    expect(invoicesToMove([row(), { ...gift, charged: true }], books).items).toEqual([]);
    expect(invoicesToMove([row({ invoice_date: '2026-11-28' })], books).items).toEqual([]);
  });

  test('another live invoice on the order, an AutoCount note that is not the rule\'s, or goods before the books start are left with the reason', () => {
    const why = (extra, on = books) => invoicesToMove([row(extra)], on).left.map((l) => l.why);
    expect(why({ other_live: 1 })).toEqual([expect.stringContaining('another live invoice')]);
    expect(why({ ac_note_sen: 0, ac_rule_sen: 50_00 })).toEqual([expect.stringContaining('AutoCount deposit note')]);
    expect(why({}, { ...books, booksStart: '2026-12-01' })).toEqual([expect.stringContaining('before the books start')]);
    expect(invoicesToMove([row({ other_live: 1 })], books).items).toEqual([]);
  });
});

describe('an invoice a cut-off run left half done', () => {
  const si = (extra = {}) => ({ invoice_number: 'SI-1', so_doc_no: 'SO-1', invoice_date: '2026-11-21', total_sen: 900_00, entries: 1, open_deposits: 0, tagged: false, ac_note_sen: 0, ac_rule_sen: 0, ...extra });

  test('is one with no entry, with a deposit invoice still open, or, once moved by this tool, without its AutoCount note', () => {
    expect(halfDone([si(), si({ ac_rule_sen: 10_00 }), si({ tagged: true, ac_rule_sen: 10_00, ac_note_sen: 10_00 })])).toEqual([]);
    for (const broken of [{ entries: 0 }, { open_deposits: 1 }, { tagged: true, ac_rule_sen: 10_00 }]) {
      expect(halfDone([si(broken)])).toEqual([expect.objectContaining({ kind: 'post', siNo: 'SI-1', soDocNo: 'SO-1', day: '2026-11-21', month: '2026-11', totalSen: 900_00 })]);
    }
  });

  test('its amount is part of the plan: another total is another plan', () => {
    const idAt = (total_sen) => planId('sales-invoices', 1, halfDone([si({ entries: 0, total_sen })]));
    expect(idAt(900_00)).toBe(idAt(900_00));
    expect(idAt(900_00)).not.toBe(idAt(800_00));
  });
});

describe('purchase-invoices', () => {
  const entry = (extra = {}) => ({ je_no: 'JE-1', entry_date: '2026-11-10', total_debit_sen: 100_00, ...extra });
  const bill = (extra = {}) => ({ invoice_number: 'PI-1', invoice_date: '2026-11-08', total_sen: 100_00, exchange_rate: 1, entries: [entry()], ...extra });
  const read = (b) => billsToBook([b], { booksStart: '2026-09-01' });

  test('no entry, an entry in another month, or one for another amount is taken; another day of the same month is not', () => {
    expect(read(bill())).toEqual({ items: [], left: [] });
    expect(read(bill({ entries: [] })).items[0]).toMatchObject({ doc: 'PI-1', fault: 'missing', month: '2026-11', myrSen: 100_00 });
    expect(read(bill({ entries: [entry({ entry_date: '2026-12-01' })] })).items[0]).toMatchObject({ fault: 'month' });
    expect(read(bill({ entries: [entry({ total_debit_sen: 90_00 })] })).items[0]).toMatchObject({ fault: 'amount' });
  });

  test('a foreign invoice is judged in ringgit, at its own rate', () => {
    expect(read(bill({ exchange_rate: 0.6, entries: [entry({ total_debit_sen: 60_00 })] }))).toEqual({ items: [], left: [] });
    expect(read(bill({ exchange_rate: 0.6 })).items[0]).toMatchObject({ fault: 'amount', myrSen: 60_00 });
  });

  test('two standing entries, no date, or a date before the books start are left to a person', () => {
    for (const b of [bill({ entries: [entry(), entry({ je_no: 'JE-2' })] }), bill({ invoice_date: null, entries: [] }), bill({ invoice_date: '2026-08-31', entries: [] })]) {
      expect(read(b)).toEqual({ items: [], left: [{ doc: 'PI-1', why: expect.any(String) }] });
    }
  });
});

/* One order's papers: RM 1,000 deposit on DI-1 (34% cost), RM 300 of it moved away by CN-1, the rest closed at SI-1 by CN-2, and RM 200 of AutoCount money taken back by CN-3. */
const papers = () => {
  const entries = [
    { id: 'e1', je_no: 'JE-1', source_type: 'CN', source_doc_no: 'CN-1', posted: true, reversed: false, entry_date: '2026-11-05', total_debit_sen: 402_00 },
    { id: 'e2', je_no: 'JE-2', source_type: 'CN', source_doc_no: 'CN-2', posted: true, reversed: false, entry_date: '2026-11-21', total_debit_sen: 938_00 },
    { id: 'e3', je_no: 'JE-3', source_type: 'CN', source_doc_no: 'CN-3', posted: true, reversed: false, entry_date: '2026-11-21', total_debit_sen: 268_00 },
    { id: 'e4', je_no: 'JE-4', source_type: 'SI', source_doc_no: 'SI-1', posted: true, reversed: false, entry_date: '2026-11-21', total_debit_sen: 900_00 },
  ];
  const line = (journal_entry_id, account_code, debit_sen, credit_sen) => ({ journal_entry_id, account_code, debit_sen, credit_sen });
  const lines = [
    line('e1', 'DEP', 300_00, 0), line('e1', 'AR', 0, 300_00), line('e1', 'ACC', 102_00, 0), line('e1', 'COS', 0, 102_00),
    line('e2', 'DEP', 700_00, 0), line('e2', 'AR', 0, 700_00), line('e2', 'ACC', 238_00, 0), line('e2', 'COS', 0, 238_00),
    line('e3', 'ACSALES', 200_00, 0), line('e3', 'AR', 0, 200_00), line('e3', 'ACC', 68_00, 0), line('e3', 'ACCOS', 0, 68_00),
    line('e4', 'AR', 900_00, 0), line('e4', 'SALES', 0, 900_00),
  ];
  const note = (n, extra) => ({ id: `n${n}`, kind: 'CN', note_number: `CN-${n}`, so_doc_no: 'SO-1', status: 'POSTED', sales_invoice_id: null, refund_pv_id: null, converted_payment_id: null, ...extra });
  return {
    roles: ROLES, autoCountRef: 'AUTOCOUNT DEPOSIT', entries, lines,
    invoices: [{ id: 's1', invoice_number: 'SI-1', so_doc_no: 'SO-1', invoice_date: '2026-11-21', total_sen: 900_00, status: 'SENT' }],
    deposits: [{ di_number: 'DI-1', so_doc_no: 'SO-1', invoice_date: '2026-11-01', amount_sen: 1000_00, cost_sen: 340_00, credit_note_id: 'n2' }],
    notes: [
      note(1, { source_doc_no: 'DI-1', note_date: '2026-11-05', total_sen: 300_00, converted_payment_id: 'new-1' }),
      note(2, { source_doc_no: 'DI-1', note_date: '2026-11-21', total_sen: 700_00, sales_invoice_id: 's1' }),
      note(3, { source_doc_no: 'AUTOCOUNT DEPOSIT', note_date: '2026-11-21', total_sen: 200_00, sales_invoice_id: 's1' }),
    ],
  };
};
const changed = (change) => { const p = papers(); change(p); return p; };

describe('read back: money that left an order', () => {
  const want = { kind: 'convert', paymentId: 'new-1', pvId: null, doc: 'SO-1', to: 'SO-2', amountSen: 300_00, day: '2026-11-05' };

  test('right: its note is posted on its day for its amount and releases its share of the cost', () => {
    expect(movedMoneyProblems(want, papers())).toEqual([]);
    const partly = changed((p) => { p.notes = [p.notes[0]]; p.deposits[0].credit_note_id = null; });
    expect(movedMoneyProblems(want, partly)).toEqual([]);
  });

  test('wrong: no note, another amount, another day, an unposted note, cost left behind, or an open deposit invoice closed too early', () => {
    for (const [change, says] of [
      [(p) => { p.notes[0].converted_payment_id = 'other'; }, 'do not add up'],
      [(p) => { p.notes[0].total_sen = 299_00; }, 'do not add up'],
      [(p) => { p.entries[0].entry_date = '2026-12-05'; }, 'not dated 2026-11-05'],
      [(p) => { p.notes[0].status = 'DRAFT'; }, 'not posted'],
      [(p) => { p.entries[0].reversed = true; }, '0 standing entries'],
      [(p) => { p.lines[1].account_code = 'BANK'; }, 'is not Dr DEP / Cr AR'],
      [(p) => { p.lines.splice(3, 1); }, 'do not release its cost'],
      [(p) => { p.notes.splice(1, 1); }, 'closed while part of it stands'],
      [(p) => { p.deposits[0].credit_note_id = null; }, 'taken back in full but not closed'],
    ]) expect(movedMoneyProblems(want, changed(change)).join('\n')).toContain(says);
  });

  test('a refund is found by its voucher', () => {
    const p = changed((x) => { x.notes[0].converted_payment_id = null; x.notes[0].refund_pv_id = 'pv-1'; });
    expect(movedMoneyProblems({ ...want, kind: 'refund', pvId: 'pv-1' }, p)).toEqual([]);
    expect(movedMoneyProblems({ ...want, kind: 'refund', pvId: 'pv-2' }, p)).toHaveLength(1);
  });
});

describe('read back: a sales invoice', () => {
  const want = { siNo: 'SI-1', soDocNo: 'SO-1', day: '2026-11-21', totalSen: 900_00, autoCountSen: 200_00 };

  test('right: one entry on its day, the order\'s deposit invoices closed at it, the AutoCount deposit taken back once', () => {
    expect(invoiceProblems(want, papers())).toEqual([]);
  });

  test('a deposit invoice dated after the invoice is closed on its own day, never before it', () => {
    const later = changed((p) => { p.deposits[0].invoice_date = '2026-11-25'; });
    expect(invoiceProblems(want, later).join('\n')).toContain('not dated 2026-11-25');
    later.notes[1].note_date = '2026-11-25';
    later.entries[1].entry_date = '2026-11-25';
    expect(invoiceProblems(want, later)).toEqual([]);
  });

  test('an invoice of RM 0 books nothing and closes nothing', () => {
    const free = changed((p) => { p.invoices[0].total_sen = 0; p.entries.pop(); });
    expect(invoiceProblems({ ...want, totalSen: 0 }, free)).toEqual([]);
    expect(invoiceProblems({ ...want, totalSen: 0 }, changed((p) => { p.invoices[0].total_sen = 0; })).join('\n')).toContain('bills nothing but has an entry');
  });

  test('wrong: missing, cancelled, another day or order, no or two entries, another amount, a deposit left open, an AutoCount deposit left in sales', () => {
    for (const [change, says] of [
      [(p) => { p.invoices = []; }, 'not found'],
      [(p) => { p.invoices[0].status = 'CANCELLED'; }, 'is CANCELLED'],
      [(p) => { p.invoices[0].so_doc_no = 'SO-9'; }, 'is on SO-9'],
      [(p) => { p.invoices[0].invoice_date = '2026-12-10'; }, 'is dated 2026-12-10, not 2026-11-21'],
      [(p) => { p.invoices[0].total_sen = 850_00; }, 'is not for the amount the plan read'],
      [(p) => { p.entries[3].reversed = true; }, '0 standing entries'],
      [(p) => { p.entries.push({ ...p.entries[3], id: 'e5' }); }, '2 standing entries'],
      [(p) => { p.entries[3].entry_date = '2026-12-10'; }, 'JE-4 is dated 2026-12-10'],
      [(p) => { p.entries[3].total_debit_sen = 800_00; }, 'is not for its total'],
      [(p) => { p.notes[1].sales_invoice_id = 's0'; }, 'is not closed by one note of this invoice'],
      [(p) => { p.notes[1].status = 'CANCELLED'; }, 'is not closed by one note of this invoice'],
      [(p) => { p.notes.pop(); }, "AutoCount deposit is not taken back"],
      [(p) => { p.lines[11].account_code = 'SALES'; }, "does not release the AutoCount deposit's cost"],
    ]) expect(invoiceProblems(want, changed(change)).join('\n')).toContain(says);
  });
});

describe('read back: a purchase invoice', () => {
  const world = (change = () => {}) => {
    const w = {
      roles: ROLES, bills: [{ invoice_number: 'PI-1', invoice_date: '2026-11-08', total_sen: 100_00, exchange_rate: 1 }],
      entries: [
        { id: 'old', je_no: 'JE-1', source_type: 'PI', source_doc_no: 'PI-1', posted: true, reversed: true, entry_date: '2026-12-01', total_debit_sen: 90_00 },
        { id: 'contra', je_no: 'JE-2', source_type: 'PI_REVERSAL', source_doc_no: 'PI-1', posted: true, reversed: false, entry_date: '2026-12-01', total_debit_sen: 90_00, reversed_by_je: 'old' },
        { id: 'new', je_no: 'JE-3', source_type: 'PI', source_doc_no: 'PI-1', posted: true, reversed: false, entry_date: '2026-11-08', total_debit_sen: 100_00 },
      ],
      lines: [{ journal_entry_id: 'new', account_code: 'PUR', debit_sen: 100_00, credit_sen: 0 }, { journal_entry_id: 'new', account_code: 'AP2', debit_sen: 0, credit_sen: 100_00 }],
    };
    change(w);
    return w;
  };
  const problems = (change) => billProblems({ doc: 'PI-1' }, world(change)).join('\n');

  test('right: one entry on the invoice day for its total, the old one taken back by a posted contra', () => {
    expect(problems()).toBe('');
  });

  test('wrong: none, on another day, for another amount, or taken back without its contra', () => {
    expect(problems((w) => { w.bills = []; })).toContain('not found');
    expect(problems((w) => { w.entries.pop(); })).toContain('0 standing entries');
    expect(problems((w) => { w.entries[2].entry_date = '2026-11-09'; })).toContain("not the invoice's day");
    expect(problems((w) => { w.lines[1].credit_sen = 90_00; })).toContain("not for the invoice's total");
    expect(problems((w) => { w.entries[1].posted = false; })).toContain('without a posted contra');
  });
});
