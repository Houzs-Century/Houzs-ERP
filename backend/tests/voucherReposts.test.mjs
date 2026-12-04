/* repost-voucher-payments.mjs's own logic (owner 2026-12-04: a fair voucher is
   owed by its organiser, not money in the bank, so one already booked into a
   bank moves to VOUCHER RECEIVED). Made-up figures. Pinned: which payments
   move, which are done or refused, the plan's id, and what a moved payment
   must look like read back. */

import { describe, expect, test } from 'vitest';
import { movedProblems, planId, voucherMoves } from '../scripts/lib/voucher-reposts.mjs';

const VR = '322-0000';
const BANK = '310-0010';
const row = (id, over = {}) => ({
  id, so_doc_no: `SO-${id}`, paid_on: '2026-09-10', amount_sen: 200_00,
  live: [{ je_no: `JE-${id}`, entry_date: '2026-09-10', debits: [BANK] }], held: [], ...over,
});

describe('which voucher payments move', () => {
  test('one booked into a bank moves, on its entry\'s own day; one already on VOUCHER RECEIVED is done', () => {
    const { moves, refused } = voucherMoves([
      row('b'),
      row('a', { paid_on: '2026-10-05', live: [{ je_no: 'JE-a', entry_date: '2026-10-05', debits: ['310-0020'] }], amount_sen: 400_00 }),
      row('done', { live: [{ je_no: 'JE-done', entry_date: '2026-09-21', debits: [VR] }] }),
    ], VR);
    expect(moves).toEqual([
      { id: 'a', so_doc_no: 'SO-a', amount_sen: 400_00, day: '2026-10-05', je_no: 'JE-a', from: '310-0020' },
      { id: 'b', so_doc_no: 'SO-b', amount_sen: 200_00, day: '2026-09-10', je_no: 'JE-b', from: BANK },
    ]);
    expect(refused).toEqual([]);
  });

  test('no live entry, several, a split debit, another day or a held entry is refused and named', () => {
    const { moves, refused } = voucherMoves([
      row('none', { live: [] }),
      row('two', { live: [row('x').live[0], row('y').live[0]] }),
      row('split', { live: [{ je_no: 'JE-split', entry_date: '2026-09-10', debits: [BANK, '310-0020'] }] }),
      row('held', { held: ['already matched on the 310-0010 statement'] }),
      row('day', { paid_on: '2026-09-11' }),
    ], VR);
    expect(moves).toEqual([]);
    expect(refused).toEqual([
      { id: 'day', so_doc_no: 'SO-day', why: 'its entry JE-day is dated 2026-09-10, the payment 2026-09-11' },
      { id: 'held', so_doc_no: 'SO-held', why: 'its entry JE-held: already matched on the 310-0010 statement' },
      { id: 'none', so_doc_no: 'SO-none', why: '0 live payment entries, not 1' },
      { id: 'split', so_doc_no: 'SO-split', why: 'its entry JE-split has 2 debit lines, not 1' },
      { id: 'two', so_doc_no: 'SO-two', why: '2 live payment entries, not 1' },
    ]);
  });

  test('the plan id moves with any move and with the target, never with the order rows came in', () => {
    const one = voucherMoves([row('a'), row('b')], VR).moves;
    const other = voucherMoves([row('b'), row('a')], VR).moves;
    expect(planId(one, VR)).toBe(planId(other, VR));
    expect(planId(one, VR)).toMatch(/^[0-9a-f]{12}$/);
    expect(planId(one, '322-0001')).not.toBe(planId(one, VR));
    expect(planId(voucherMoves([row('a', { amount_sen: 1 }), row('b')], VR).moves, VR)).not.toBe(planId(one, VR));
  });
});

describe('a moved payment, read back', () => {
  const want = { id: 'p', day: '2026-09-10', amount_sen: 200_00, je_no: 'JE-1', target: VR };
  const entry = (je_no, over = {}) => ({
    je_no, posted: true, reversed: false, entry_date: '2026-09-10',
    lines: [{ account_code: VR, debit_sen: 200_00, credit_sen: 0 }, { account_code: '300-0000', debit_sen: 0, credit_sen: 200_00 }], ...over,
  });
  const old = entry('JE-1', { reversed: true, lines: [{ account_code: BANK, debit_sen: 200_00, credit_sen: 0 }] });

  test('right: the old entry reversed, one live entry that day, Dr VOUCHER RECEIVED and one credit, each the amount', () => {
    expect(movedProblems({ want, entries: [old, entry('JE-2')] })).toEqual([]);
  });

  test('each way it can be wrong is named', () => {
    const debitWrong = "payment p: its entry is not one debit of the payment's amount on 322-0000";
    const creditWrong = "payment p: its entry is not one credit of the payment's amount";
    expect(movedProblems({ want, entries: [{ ...old, reversed: false }] })).toEqual([
      'payment p: its old entry JE-1 is not reversed', debitWrong, creditWrong,
    ]);
    expect(movedProblems({ want, entries: [old] })).toEqual(['payment p: 0 live payment entries, not 1']);
    expect(movedProblems({ want, entries: [old, entry('JE-2', { posted: false })] })).toEqual(['payment p: 0 live payment entries, not 1']);
    expect(movedProblems({ want, entries: [old, entry('JE-2'), entry('JE-3')] })).toEqual(['payment p: 2 live payment entries, not 1']);
    expect(movedProblems({ want, entries: [old, entry('JE-2', { entry_date: '2026-12-04' })] }))
      .toEqual(['payment p: its entry is dated 2026-12-04, not 2026-09-10']);
    const half = [{ account_code: VR, debit_sen: 100_00, credit_sen: 0 }, { account_code: '300-0000', debit_sen: 0, credit_sen: 100_00 }];
    expect(movedProblems({ want, entries: [old, entry('JE-2', { lines: half })] })).toEqual([debitWrong, creditWrong]);
  });
});
