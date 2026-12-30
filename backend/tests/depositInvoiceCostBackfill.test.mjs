/* backfill-deposit-invoice-cost.mjs's own logic (owner 2026-11-26: deposit
   invoices book 34% as cost, 「记」; owner 2026-12-29: 2990's 55%, the ones a
   note already took back included). Made-up figures. Pinned: the cost one
   invoice books, the plan's id, the account's new name, and the shape an
   invoice and its notes, posted again, must have when read back. */

import { describe, expect, test } from 'vitest';
import { costOf, nameWithShare, noteProblems, planId, repostProblems } from '../scripts/lib/deposit-invoice-cost-backfill.mjs';

const ROLES = { AR: '300-0000', DEPOSIT_INCOME: '509-0000', DEPOSIT_COST: '619-0000', DEPOSIT_COST_ACCRUAL: '410-0080' };

describe('costOf, nameWithShare and planId', () => {
  test('the cost is the share of the deposit in whole sen, also of an amount read as text', () => {
    expect(costOf(100_000, 34)).toBe(34_000);
    expect(costOf('12345', 34)).toBe(4_197);
  });
  test('the share in the account\'s name follows; a name without one stays', () => {
    expect(nameWithShare('COST BASED ON DEPOSIT (34%)', 55)).toBe('COST BASED ON DEPOSIT (55%)');
    expect(nameWithShare('COST BASED ON DEPOSIT (33.5%)', 55)).toBe('COST BASED ON DEPOSIT (55%)');
    expect(nameWithShare('DEPOSIT COST (2990)', 55)).toBe('DEPOSIT COST (2990)');
  });
  test('the same invoices give the same id in any order; another share, amount or entry, or a note come or gone, is another plan', () => {
    const note = { note_number: 'HC-CN-2610-001', total_sen: 60_000, je_no: 'JE-3' };
    const rest = { note_number: 'HC-CN-2610-002', total_sen: 40_000, je_no: 'JE-4' };
    const a = [
      { di_number: 'HC-DI-2609-001', amount_sen: 100_000, je_no: 'JE-1', notes: [note, rest] },
      { di_number: 'HC-DI-2609-002', amount_sen: 50_000, je_no: 'JE-2', notes: [] },
    ];
    expect(planId(34, [...a].reverse())).toBe(planId(34, a));
    expect(planId(34, a)).toMatch(/^[0-9a-f]{12}$/);
    expect(planId(35, a)).not.toBe(planId(34, a));
    for (const over of [{ amount_sen: 100_001 }, { je_no: 'JE-9' }, { notes: [note] }, { notes: [rest, note] }, { notes: [{ ...note, je_no: 'JE-9' }, rest] }, { notes: [{ ...note, total_sen: 60_001 }, rest] }]) {
      expect(planId(34, [{ ...a[0], ...over }, a[1]])).not.toBe(planId(34, a));
    }
  });
});

describe('repostProblems', () => {
  const di = { di_number: 'HC-DI-2609-001', amount_sen: 100_000, cost_sen: 34_000, je_no: 'JE-9', invoice_date: '2026-09-02', party_code: '300-C002' };
  const entries = [
    { id: 'e1', je_no: 'JE-1', source_type: 'DI', source_doc_no: 'HC-DI-2609-001', reversed: true, posted: true, entry_date: '2026-09-02', reversed_by_je: null },
    { id: 'e2', je_no: 'JE-2', source_type: 'DI_REVERSAL', source_doc_no: 'HC-DI-2609-001', reversed: false, posted: true, entry_date: '2026-09-02', reversed_by_je: 'e1' },
    { id: 'e9', je_no: 'JE-9', source_type: 'DI', source_doc_no: 'HC-DI-2609-001', reversed: false, posted: true, entry_date: '2026-09-02', reversed_by_je: null },
  ];
  const lines = [
    { journal_entry_id: 'e9', account_code: '300-0000', debit_sen: 100_000, credit_sen: 0, party_code: '300-C002' },
    { journal_entry_id: 'e9', account_code: '509-0000', debit_sen: 0, credit_sen: 100_000, party_code: null },
    { journal_entry_id: 'e9', account_code: '619-0000', debit_sen: 34_000, credit_sen: 0, party_code: null },
    { journal_entry_id: 'e9', account_code: '410-0080', debit_sen: 0, credit_sen: 34_000, party_code: null },
  ];
  const check = (over = {}) => repostProblems({ di, oldJeNo: 'JE-1', entries, lines, roles: ROLES, pct: 34, ...over });

  test('as it should be: no problem', () => {
    expect(check()).toEqual([]);
  });
  test('the wrong cost recorded, or a second standing entry', () => {
    expect(check({ di: { ...di, cost_sen: 0 } })).toEqual(['HC-DI-2609-001: does not record 34% of the deposit as its cost']);
    expect(check({ entries: [...entries.slice(0, 2), { ...entries[0], reversed: false }, entries[2]] })[0]).toMatch(/2 standing DI entries/);
  });
  test('an old entry not reversed, or its contra on another day', () => {
    expect(check({ entries: [{ ...entries[0], reversed: false, je_no: 'JE-1' }, entries[1], { ...entries[2] }] }).join(' ')).toMatch(/standing DI entries|not reversed/);
    expect(check({ entries: [entries[0], { ...entries[1], entry_date: '2026-11-26' }, entries[2]] })).toEqual(['HC-DI-2609-001: the old entry JE-1 has no posted contra on its own day']);
  });
  test('a new entry without the cost lines, or with another party', () => {
    const shaped = /is not Dr 300-0000 \(the invoice's party\) \/ Cr 509-0000 for the deposit and Dr 619-0000 \/ Cr 410-0080 for 34% of it/;
    expect(check({ lines: lines.slice(0, 2) }).join(' ')).toMatch(shaped);
    expect(check({ lines: [{ ...lines[0], party_code: '300-C001' }, ...lines.slice(1)] }).join(' ')).toMatch(shaped);
    expect(check({ lines: [...lines.slice(0, 2), { ...lines[2], debit_sen: 33_999 }, lines[3]] }).join(' ')).toMatch(shaped);
  });
});

describe('noteProblems', () => {
  const di = { di_number: '2990-DI-2609-001', amount_sen: 100_000, cost_sen: 55_000 };
  const cn = (id, no, amount, cost) => [
    { journal_entry_id: id, account_code: '509-0000', debit_sen: amount, credit_sen: 0, party_code: null, project_id: null },
    { journal_entry_id: id, account_code: '300-0000', debit_sen: 0, credit_sen: amount, party_code: `cust-${no}`, project_id: null },
    ...(cost > 0 ? [
      { journal_entry_id: id, account_code: '410-0080', debit_sen: cost, credit_sen: 0, party_code: null, project_id: null },
      { journal_entry_id: id, account_code: '619-0000', debit_sen: 0, credit_sen: cost, party_code: null, project_id: null },
    ] : []),
  ];
  const paper = (no, day, ids) => [
    { id: ids.old, je_no: `JE-${ids.old}`, source_type: 'CN', source_doc_no: no, reversed: true, posted: true, entry_date: day, reversed_by_je: null },
    { id: ids.contra, je_no: `JE-${ids.contra}`, source_type: 'CN_REVERSAL', source_doc_no: no, reversed: false, posted: true, entry_date: day, reversed_by_je: ids.old },
    { id: ids.now, je_no: `JE-${ids.now}`, source_type: 'CN', source_doc_no: no, reversed: false, posted: true, entry_date: day, reversed_by_je: null },
  ];
  const notes = [
    { note_number: 'CN-B', total_sen: 99_990, je_no: 'JE-b3', note_date: '2026-10-05' },
    { note_number: 'CN-A', total_sen: 10, je_no: 'JE-a3', note_date: '2026-10-03' },
  ];
  const renewed = [{ noteNumber: 'CN-B', oldJeNo: 'JE-b1' }, { noteNumber: 'CN-A', oldJeNo: 'JE-a1' }];
  const entries = [...paper('CN-B', '2026-10-05', { old: 'b1', contra: 'b2', now: 'b3' }), ...paper('CN-A', '2026-10-03', { old: 'a1', contra: 'a2', now: 'a3' })];
  const lines = [...cn('b1', 'x', 99_990, 0), ...cn('b3', 'x', 99_990, 54_995), ...cn('a1', 'x', 10, 0), ...cn('a3', 'x', 10, 5)];
  const check = (over = {}) => noteProblems({ di, notes, renewed, entries, lines, roles: ROLES, ...over });
  const edit = (rows, at, over) => rows.map((r, i) => (i === at ? { ...r, ...over } : r));

  test('as they should be, in the order they were posted, the cost between them to the sen: no problem', () => {
    expect(check()).toEqual([]);
    expect(noteProblems({ di, notes: [], renewed: [], entries: [], lines: [], roles: ROLES })).toEqual([]);
  });
  test('taken in the other order the shares fall another way, and that is said', () => {
    expect(check({ notes: [notes[1], notes[0]] })).toEqual([
      'CN-A: JE-a3 is not JE-a1 with its share of the cost released', 'CN-B: JE-b3 is not JE-b1 with its share of the cost released',
    ]);
  });
  test('a note without the release, with another line changed, on another day or on two entries', () => {
    expect(check({ lines: [...lines.slice(0, 2), ...cn('b3', 'x', 99_990, 0), ...lines.slice(6)] })).toEqual(['CN-B: JE-b3 is not JE-b1 with its share of the cost released']);
    expect(check({ lines: edit(lines, 3, { party_code: 'cust-other' }) })).toEqual(['CN-B: JE-b3 is not JE-b1 with its share of the cost released']);
    expect(check({ lines: edit(lines, 2, { project_id: 7 }) })).toEqual(['CN-B: JE-b3 is not JE-b1 with its share of the cost released']);
    expect(check({ entries: edit(entries, 2, { entry_date: '2026-12-29' }) })).toEqual(["CN-B: JE-b3 is dated 2026-12-29, not the paper's day"]);
    expect(check({ entries: edit(entries, 0, { reversed: false }) })).toEqual(['CN-B: 2 standing CN entries, expected one']);
    expect(check({ entries: edit(entries, 2, { posted: false }) })).toEqual(['CN-B: JE-b3 is not posted']);
  });
  test('an old entry without its contra on its own day, or a note that never had an entry', () => {
    expect(check({ entries: edit(entries, 1, { entry_date: '2026-12-29' }) })).toEqual(['CN-B: the old entry JE-b1 has no posted contra on its own day']);
    expect(check({ renewed: [{ noteNumber: 'CN-B', oldJeNo: null }, renewed[1]] })).toEqual(['CN-B: had no entry of its own to post again']);
  });
  test('a note posted since stands by itself when it releases its share, and is named when it does not', () => {
    expect(check({ renewed: [renewed[0]] })).toEqual([]);
    expect(check({ renewed: [renewed[0]], lines: [...lines.slice(0, 6), ...cn('a1', 'x', 10, 0), ...cn('a3', 'x', 10, 0)] })).toEqual(['CN-A: does not release its share of the cost of 2990-DI-2609-001']);
  });
  test('one posted again that is no longer a posted note of the invoice', () => {
    expect(check({ notes: [notes[0]] })).toEqual(['CN-A: was posted again, but is not a posted note of 2990-DI-2609-001']);
  });
});
