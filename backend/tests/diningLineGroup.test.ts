import { describe, expect, test } from 'vitest';
// @ts-expect-error plain .mjs lib
import { linesToRestamp, flipRisk, diningHints, saysDining, planProductMoves } from '../scripts/lib/dining-line-group.mjs';
import { isHardBoundLine } from '../src/scm/lib/so-stock-allocation';
import { computeVariantKey } from '../src/scm/shared/variant-key';

const cats = new Map([
  ['AN-DINING LEG', 'DINING'],
  ['MAJ-TABLE TOP', 'DINING'],
  ['SQUARE PILLOW', 'FABRIC_ACCESSORY'],
  ['ROUND STOOL', 'OTHERS'],
]);

type P = { id: string; code: string; name: string; category: string; model_id: string | null; model_code: string | null; model_name: string | null; model_category: string | null };
const sku = (id: string, code: string, name: string, category: string, model?: [string, string, string]): P => ({
  id, code, name, category,
  model_id: model ? model[0] : null, model_code: model ? model[1] : null, model_name: model ? model[1] : null, model_category: model ? model[2] : null,
});

describe('recategorise-dining: which lines move (owner 2026-12-07)', () => {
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

describe('recategorise-dining: which products move', () => {
  test('a SKU saying DINING moves; a look-alike without the word does not', () => {
    expect(saysDining({ code: 'AN-dining LEG', name: '' })).toBe(true);
    expect(saysDining({ code: 'ROUND TABLE', name: 'Marble table' })).toBe(false);
  });

  test('a model moves with all its SKUs, SERVICE is held back, a taken model code is refused', () => {
    const products = [
      sku('1', 'AN-DINING LEG', 'Dining leg', 'OTHERS'),
      sku('2', 'MAJ-TOP', 'Majestic top', 'OTHERS', ['m1', 'MAJ DINING', 'OTHERS']),
      sku('3', 'MAJ-CHAIR', 'Majestic chair', 'OTHERS', ['m1', 'MAJ DINING', 'OTHERS']),
      sku('4', 'DINING ASSEMBLY', 'Assembly', 'SERVICE'),
      sku('5', 'OAK-DINING', 'Oak', 'ACCESSORY', ['m2', 'OAK', 'ACCESSORY']),
      sku('6', 'OLD-DINING', 'Already', 'DINING'),
      sku('7', 'ROUND TABLE', 'Round table', 'OTHERS'),
      sku('8', 'OAK-STOOL', 'Oak stool', 'ACCESSORY', ['m2', 'OAK', 'ACCESSORY']),
    ];
    const plan = planProductMoves(products, new Set(['OAK']));
    expect(plan.loose.map((p: P) => p.id)).toEqual(['1']);
    expect(plan.models.map((m: { model_id: string }) => m.model_id)).toEqual(['m1']);
    expect(plan.models[0].skus.map((p: P) => p.id)).toEqual(['2', '3']);
    expect(plan.heldBack.map((p: P) => p.id)).toEqual(['4']);
    expect(plan.refusedModels.map((m: { model_id: string }) => m.model_id)).toEqual(['m2']);
    expect(plan.ridesWithModel).toEqual([]);
  });

  test('a model SKU that does not itself say DINING is listed as riding with its model', () => {
    const products = [
      sku('1', 'ELM-DINING-T', 'Elm dining table', 'OTHERS', ['m1', 'ELM', 'OTHERS']),
      sku('2', 'ELM-BENCH', 'Elm bench', 'OTHERS', ['m1', 'ELM', 'OTHERS']),
    ];
    const plan = planProductMoves(products, new Set());
    expect(plan.ridesWithModel.map((p: P) => p.id)).toEqual(['2']);
  });
});
