import { describe, expect, it } from 'vitest';
import { computeSofaSellingResult, findModule, groupSofas, moduleFootprint, SOFA_MODULES, type Cell } from '../src/scm/shared/sofa-build';
import { computeSofaSellingResult as frontendSellingResult } from '../../frontend/src/vendor/shared/sofa-build';
import type { SofaComboRow, SofaPricedAccessory } from '../src/scm/shared/sofa-combo-pricing';

const seven: Cell = { id: 'a', moduleId: '7FT', x: 200, y: 200, rot: 0 };
const six = (x: number, y: number, rot: Cell['rot']): Cell => ({ id: 'b', moduleId: '6FT', x, y, rot });
const turned = ([90, 270] as const).flatMap((rot) => [
  { where: 'off its right end', rot, cells: [seven, six(413, 200, rot)] },
  { where: 'off its left end', rot, cells: [seven, six(105, 200, rot)] },
  { where: 'in front, at the right', rot, cells: [seven, six(318, 295, rot)] },
  { where: 'in front, at the left', rot, cells: [seven, six(200, 295, rot)] },
]);
const layouts = [{ where: 'end to end', rot: 0, cells: [seven, six(413, 200, 0)] }, ...turned];

const set: SofaComboRow = {
  id: 'set', baseModel: '8212', modules: [['6FT'], ['7FT']],
  accessories: [{ modelId: 'cushion', qty: 3 }, { modelId: 'support', qty: 3 }],
  tier: 'PRICE_1', customerId: null, pricesByHeight: { DEFAULT: 499_000 }, effectiveFrom: '2026-12-17',
};
const pieces: SofaPricedAccessory[] = ['a', 'a', 'b'].flatMap((cellId, i) => [
  { id: `cushion${i}`, modelId: 'cushion', cellId, priceSen: 29_000 },
  { id: `support${i}`, modelId: 'support', cellId, priceSen: 39_000 },
]);
const prices = { '7FT': 189_000, '6FT': 169_000 };

describe('2990 sofas sold by length: a set of two pieces', () => {
  it.each(layouts)('re-prices at the set price the POS charged: 6FT $where, turned $rot', ({ cells }) => {
    const result = computeSofaSellingResult(cells, 'DEFAULT', prices, [set], pieces);
    expect(result.total).toBe(499_000);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.comboMatchedAccessoryIds).toHaveLength(6);
    expect(frontendSellingResult(cells, 'DEFAULT', prices, [set], pieces)).toEqual(result);
  });

  it('re-prices the set with round corners too, wherever its 6FT is turned', () => {
    const { w, d } = findModule('CURVE')!;
    const curve: Cell = { id: 'a', moduleId: 'CURVE', x: 200, y: 200, rot: 0 };
    const curveSet: SofaComboRow = { ...set, id: 'curve', modules: [['6FT'], ['CURVE']] };
    for (const at of [six(200 + w, 200, 0), six(200 + w, 200, 90), six(105, 200, 270), six(200 + w - 95, 200 + d, 90), six(200, 200 + d, 270)]) {
      const result = computeSofaSellingResult([curve, at], 'DEFAULT', { ...prices, CURVE: 209_000 }, [curveSet, set], pieces);
      expect(result.total).toBe(499_000);
      expect(result.groups).toMatchObject([{ comboId: 'curve' }]);
      expect(frontendSellingResult([curve, at], 'DEFAULT', { ...prices, CURVE: 209_000 }, [curveSet, set], pieces)).toEqual(result);
    }
  });

  it('keeps the pieces touching at every seat size, because the length is the name', () => {
    for (const [id, cm] of [['4FT', 122], ['5FT', 152], ['6FT', 183], ['7FT', 213]] as const) {
      expect(moduleFootprint(findModule(id)!, 0, '32')).toEqual({ w: cm, h: 95 });
    }
    for (const { cells } of layouts) expect(groupSofas(cells, '32')).toHaveLength(1);
  });

  it('charges two pieces that do not touch at their own prices', () => {
    const result = computeSofaSellingResult([seven, six(423, 200, 90)], 'DEFAULT', prices, [set], pieces);
    expect(result.total).toBe(358_000);
    expect(result.groups.flatMap((g) => g.comboMatchedAccessoryIds)).toEqual([]);
  });

  it('does not join the front of a seat that has a back', () => {
    expect(groupSofas([seven, { id: 'c', moduleId: '1NA', x: 413, y: 200, rot: 90 }], 'DEFAULT')).toHaveLength(2);
  });

  it('leaves the ERP pickers and the PO layout drawing as they were', () => {
    expect(SOFA_MODULES.filter((m) => /^(\dFT|CURVE)$/.test(m.id))).toEqual([]);
  });
});
