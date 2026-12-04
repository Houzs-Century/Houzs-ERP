/* repost-voucher-payments.mjs's own logic (owner 2026-12-04: a fair voucher is
   owed by its organiser, not money in the bank, and a payment method of its
   own, not a Bank transfer sub-type). Made-up figures. Pinned: what the
   company's lists need, which payments change, which are done or refused, the
   plan's id, and what a changed payment and the lists must look like read
   back. */

import { describe, expect, test } from 'vitest';
import { listProblems, listSteps, movedProblems, movesIn, planId, scopeOf, voucherMoves } from '../scripts/lib/voucher-reposts.mjs';

const VR = '322-0000';
const BANK = '310-0010';
const row = (id, over = {}) => ({
  id, so_doc_no: `SO-${id}`, method: 'transfer', version: 1, paid_on: '2026-09-10', amount_sen: 200_00,
  live: [{ je_no: `JE-${id}`, entry_date: '2026-09-10', debits: [BANK] }], held: [], ...over,
});
const method = (value, over = {}) => ({ id: `m-${value}`, value, sort_order: 1, active: true, ...over });
const subType = (value, over = {}) => ({ id: `t-${value}`, value, sort_order: 1, active: true, ...over });

describe('the company\'s lists', () => {
  test('no Voucher method: added after the last method; a voucher sub-type that is on is turned off', () => {
    expect(listSteps(
      [method('Merchant'), method('Online', { sort_order: 2 }), method('Installment', { sort_order: 3, active: false }), method('Cash', { sort_order: 4 })],
      [subType('DuitNow'), subType('Voucher', { sort_order: 5 }), subType('voucher old', { active: false })],
    )).toEqual([
      { kind: 'add_method', value: 'Voucher', label: 'Voucher', sort_order: 5 },
      { kind: 'sub_type_off', id: 't-Voucher', value: 'Voucher' },
    ]);
  });

  test('a Voucher method that is off is turned on; lists already right need nothing', () => {
    expect(listSteps([method('Cash'), method('Voucher', { active: false })], [])).toEqual([{ kind: 'method_on', id: 'm-Voucher' }]);
    expect(listSteps([method('Cash'), method('Voucher')], [subType('Voucher', { active: false })])).toEqual([]);
  });

  test('read back: one Voucher method, on, and no voucher sub-type on', () => {
    expect(listProblems([method('Voucher')], [subType('Voucher', { active: false })])).toEqual([]);
    expect(listProblems([], [])).toEqual(['the Voucher payment method is not one row, on (0 found)']);
    expect(listProblems([method('Voucher', { active: false })], [subType('Voucher')])).toEqual([
      'the Voucher payment method is not one row, on (1 found)', 'the sub-type Voucher is still on',
    ]);
  });
});

describe('which voucher payments change', () => {
  test('an older one in a bank is re-keyed and moves; one already on VOUCHER RECEIVED is only re-keyed; the Voucher method there is done', () => {
    const { moves, refused } = voucherMoves([
      row('b'),
      row('a', { paid_on: '2026-10-05', live: [{ je_no: 'JE-a', entry_date: '2026-10-05', debits: ['310-0020'] }], amount_sen: 400_00, version: 3 }),
      row('on', { live: [{ je_no: 'JE-on', entry_date: '2026-09-21', debits: [VR] }] }),
      row('done', { method: 'voucher', version: 2, live: [{ je_no: 'JE-done', entry_date: '2026-09-21', debits: [VR] }] }),
    ], VR);
    expect(moves).toEqual([
      { id: 'a', so_doc_no: 'SO-a', amount_sen: 400_00, day: '2026-10-05', version: 3, je_no: 'JE-a', from: '310-0020' },
      { id: 'b', so_doc_no: 'SO-b', amount_sen: 200_00, day: '2026-09-10', version: 1, je_no: 'JE-b', from: BANK },
      { id: 'on', so_doc_no: 'SO-on', amount_sen: 200_00, day: '2026-09-10', version: 1, je_no: 'JE-on', from: null },
    ]);
    expect(refused).toEqual([]);
  });

  test('no live entry, several, a split debit, another day, a held entry or the Voucher method off VOUCHER RECEIVED is refused and named', () => {
    const { moves, refused } = voucherMoves([
      row('none', { live: [] }),
      row('two', { live: [row('x').live[0], row('y').live[0]] }),
      row('split', { live: [{ je_no: 'JE-split', entry_date: '2026-09-10', debits: [BANK, '310-0020'] }] }),
      row('held', { held: ['already matched on the 310-0010 statement'] }),
      row('day', { paid_on: '2026-09-11' }),
      row('off', { method: 'voucher' }),
    ], VR);
    expect(moves).toEqual([]);
    expect(refused).toEqual([
      { id: 'day', so_doc_no: 'SO-day', why: 'its entry JE-day is dated 2026-09-10, the payment 2026-09-11' },
      { id: 'held', so_doc_no: 'SO-held', why: 'its entry JE-held: already matched on the 310-0010 statement' },
      { id: 'none', so_doc_no: 'SO-none', why: '0 live payment entries, not 1' },
      { id: 'off', so_doc_no: 'SO-off', why: `keyed Voucher, but its entry JE-off debits ${BANK}` },
      { id: 'split', so_doc_no: 'SO-split', why: 'its entry JE-split has 2 debit lines, not 1' },
      { id: 'two', so_doc_no: 'SO-two', why: '2 live payment entries, not 1' },
    ]);
  });

  test('the plan id moves with the scope, any list step, any payment and the target, never with the order rows came in', () => {
    const steps = listSteps([method('Cash')], [subType('Voucher')]);
    const one = voucherMoves([row('a'), row('b')], VR).moves;
    const other = voucherMoves([row('b'), row('a')], VR).moves;
    expect(planId(steps, one, VR, 'all')).toBe(planId(steps, other, VR, 'all'));
    expect(planId(steps, one, VR, 'all')).toMatch(/^[0-9a-f]{12}$/);
    expect(planId(steps, [], VR, 'lists')).not.toBe(planId(steps, [], VR, 'all'));
    expect(planId([], one, VR, 'all')).not.toBe(planId(steps, one, VR, 'all'));
    expect(planId(steps, one, '322-0001', 'all')).not.toBe(planId(steps, one, VR, 'all'));
    expect(planId(steps, voucherMoves([row('a', { amount_sen: 1 }), row('b')], VR).moves, VR, 'all')).not.toBe(planId(steps, one, VR, 'all'));
    expect(planId(steps, voucherMoves([row('a', { version: 2 }), row('b')], VR).moves, VR, 'all')).not.toBe(planId(steps, one, VR, 'all'));
  });
});

describe('what a run changes (owner 2026-12-04: 只加 Voucher)', () => {
  test('SCOPE is lists or all, any case and spacing; anything else is no scope', () => {
    expect(scopeOf('lists')).toBe('lists');
    expect(scopeOf(' ALL ')).toBe('all');
    for (const v of [undefined, null, '', 'list', 'payments', 'none']) expect(scopeOf(v)).toBeNull();
  });

  test('a lists run changes no payment; an all run changes every planned one', () => {
    const { moves } = voucherMoves([row('a'), row('b')], VR);
    expect(movesIn('lists', moves)).toEqual([]);
    expect(movesIn('all', moves)).toEqual(moves);
  });
});

describe('a changed payment, read back', () => {
  const want = { id: 'p', day: '2026-09-10', amount_sen: 200_00, version: 1, je_no: 'JE-1', moved: true, target: VR };
  const payment = { method: 'voucher', online_type: null, version: 2 };
  const entry = (je_no, over = {}) => ({
    je_no, posted: true, reversed: false, entry_date: '2026-09-10',
    lines: [{ account_code: VR, debit_sen: 200_00, credit_sen: 0 }, { account_code: '300-0000', debit_sen: 0, credit_sen: 200_00 }], ...over,
  });
  const old = entry('JE-1', { reversed: true, lines: [{ account_code: BANK, debit_sen: 200_00, credit_sen: 0 }] });
  const read = (over = {}) => movedProblems({ want, payment, receipt: { status: 'DRAFT', method: 'voucher' }, entries: [old, entry('JE-2')], ...over });

  test('right: the Voucher method at the next version, the draft receipt saying so, the old entry reversed, one live entry that day, Dr VOUCHER RECEIVED and one credit', () => {
    expect(read()).toEqual([]);
    expect(read({ receipt: null })).toEqual([]);
    expect(read({ receipt: { status: 'FORMAL', method: 'transfer' } })).toEqual([]);
  });

  test('only re-keyed: its entry was on VOUCHER RECEIVED already and is still the live one', () => {
    const stays = entry('JE-1');
    expect(movedProblems({ want: { ...want, moved: false }, payment, receipt: null, entries: [stays] })).toEqual([]);
    expect(movedProblems({ want: { ...want, moved: false }, payment, receipt: null, entries: [{ ...stays, reversed: true }, entry('JE-2')] }))
      .toEqual(['payment p: its entry JE-1 is not live any more']);
  });

  test('each way it can be wrong is named', () => {
    const notVoucher = 'payment p: it is not the Voucher method with no sub-type at version 2';
    const debitWrong = "payment p: its entry is not one debit of the payment's amount on 322-0000";
    const creditWrong = "payment p: its entry is not one credit of the payment's amount";
    expect(read({ payment: { method: 'transfer', online_type: 'Voucher', version: 1 } })).toEqual([notVoucher]);
    expect(read({ payment: { ...payment, online_type: 'Voucher' } })).toEqual([notVoucher]);
    expect(read({ payment: null })).toEqual([notVoucher]);
    expect(read({ receipt: { status: 'DRAFT', method: 'transfer' } })).toEqual(['payment p: its draft receipt still says transfer']);
    expect(read({ entries: [{ ...old, reversed: false }] })).toEqual([
      'payment p: its old entry JE-1 is not reversed', debitWrong, creditWrong,
    ]);
    expect(read({ entries: [old] })).toEqual(['payment p: 0 live payment entries, not 1']);
    expect(read({ entries: [old, entry('JE-2', { posted: false })] })).toEqual(['payment p: 0 live payment entries, not 1']);
    expect(read({ entries: [old, entry('JE-2'), entry('JE-3')] })).toEqual(['payment p: 2 live payment entries, not 1']);
    expect(read({ entries: [old, entry('JE-2', { entry_date: '2026-12-04' })] })).toEqual(['payment p: its entry is dated 2026-12-04, not 2026-09-10']);
    const half = [{ account_code: VR, debit_sen: 100_00, credit_sen: 0 }, { account_code: '300-0000', debit_sen: 0, credit_sen: 100_00 }];
    expect(read({ entries: [old, entry('JE-2', { lines: half })] })).toEqual([debitWrong, creditWrong]);
  });
});
