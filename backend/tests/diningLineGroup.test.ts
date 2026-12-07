import { describe, expect, test } from 'vitest';
// @ts-expect-error plain .mjs lib
import { linesToRestamp, flipRisk, diningHints } from '../scripts/lib/dining-line-group.mjs';
import { isHardBoundLine } from '../src/scm/lib/so-stock-allocation';
import { computeVariantKey } from '../src/scm/shared/variant-key';

const cats = new Map([
  ['AN-DINING LEG', 'DINING'],
  ['MAJ-TABLE TOP', 'DINING'],
  ['SQUARE PILLOW', 'FABRIC_ACCESSORY'],
  ['ROUND STOOL', 'OTHERS'],
]);

describe('restamp-dining-line-group: which lines move (owner 2026-12-07)', () => {
  test('a DINING SKU still carrying `others` is restamped, so it binds', () => {
    const lines = [
      { id: '1', item_code: 'an-dining leg ', item_group: 'others' },
      { id: '2', item_code: 'MAJ-TABLE TOP', item_group: null },
      { id: '3', item_code: 'MAJ-TABLE TOP', item_group: 'dining' },
      { id: '4', item_code: 'SQUARE PILLOW', item_group: 'others' },
      { id: '5', item_code: 'ROUND STOOL', item_group: 'others' },
      { id: '6', item_code: 'NOT IN MASTER', item_group: 'others' },
    ];
    expect(linesToRestamp(lines, cats).map((l: { id: string }) => l.id)).toEqual(['1', '2']);
    expect(isHardBoundLine('others', 'AN-DINING LEG')).toBe(false);
    expect(isHardBoundLine('dining', 'AN-DINING LEG')).toBe(true);
  });

  test('the restamp moves no stock bucket: dining and others share a variant key', () => {
    const v = { fabricCode: 'X1', specials: ['marble top'] };
    expect(computeVariantKey('dining', v)).toBe(computeVariantKey('others', v));
  });

  test('stock effect of binding a line', () => {
    expect(flipRisk({ stock_status: 'READY', qty: 2, po_received: 0 })).toBe('loses-pooled-stock');
    expect(flipRisk({ stock_status: 'PARTIAL', qty: 2, po_received: 1 })).toBe('part-covered-by-own-po');
    expect(flipRisk({ stock_status: 'READY', qty: 2, po_received: 2 })).toBe('covered-by-own-po');
    expect(flipRisk({ stock_status: 'PENDING', qty: 2, po_received: 0 })).toBe('no-stock-held');
  });

  test('the owner-review hint names what matched and never a sofa', () => {
    expect(diningHints('ROUND STOOL marble')).toEqual(['STOOL', 'MARBLE']);
    expect(diningHints('8030-1NA SOFA')).toEqual([]);
  });
});
