/* place-stranded-amendment-charges.mjs's own logic (owner 2026-12-08 「加上去」:
   HC-SO-009970's RM 150 transport, added by a change request after its DO, goes
   onto that DO). Made-up lines. Pinned: which order lines count as stranded
   charges, and that the plan's id names the selection, not its order. */

import { describe, expect, test } from 'vitest';
import { planId, strandedChargeLines } from '../scripts/lib/stranded-amendment-charges.mjs';
import { isServiceLine } from '../src/scm/shared/service-sku.ts';

const isCharge = (l) => isServiceLine({ itemGroup: l.item_group, itemCode: l.item_code });
const line = (id, item_code, item_group, extra = {}) => ({ id, item_code, item_group, qty: 1, unit_price_sen: 0, cancelled: false, ...extra });

describe('strandedChargeLines', () => {
  const lines = [
    line('mattress', 'ERGOTEX ERGOLITE MATT (Q)', 'mattress', { unit_price_sen: 860_000 }),
    line('gift', 'JM-CL JAC WP MP (Q)', 'accessories'),
    line('transport', 'TRANSPORTATION CHARGES', 'service', { unit_price_sen: 15_000 }),
  ];

  test('a charge line no live DO line carries is stranded; a product line on no DO is not a charge', () => {
    const out = strandedChargeLines(lines, ['mattress'], isCharge);
    expect(out.map((l) => l.id)).toEqual(['transport']);
  });

  test('a charge a live DO line already carries is not stranded', () => {
    expect(strandedChargeLines(lines, ['mattress', 'transport'], isCharge)).toEqual([]);
  });

  test('a cancelled charge line is never placed', () => {
    const cancelled = [line('old-fee', 'TRANSPORTATION CHARGES', 'service', { cancelled: true })];
    expect(strandedChargeLines(cancelled, [], isCharge)).toEqual([]);
  });

  test('a RM 0 charge is still a charge (the driver needs the disposal on the DO)', () => {
    const disposal = [line('dispose', 'DISPOSE MATTRESS', 'service')];
    expect(strandedChargeLines(disposal, [], isCharge).map((l) => l.id)).toEqual(['dispose']);
  });
});

describe('planId', () => {
  const a = { docNo: 'HC-SO-1', soItemId: 'l1', doId: 'd1' };
  const b = { docNo: 'HC-SO-2', soItemId: 'l2', doId: 'd2' };

  test('the same selection in another order has the same id', () => {
    expect(planId([a, b])).toBe(planId([b, a]));
    expect(planId([a])).toMatch(/^[0-9a-f]{12}$/);
  });

  test('a line bound for another DO changes the id', () => {
    expect(planId([a])).not.toBe(planId([{ ...a, doId: 'd9' }]));
  });
});
