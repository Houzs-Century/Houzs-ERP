import { describe, expect, it } from 'vitest';
import { editPlans, findReady, measured, newParcels, parcelProblem, plansFor, plansProblem, slotDays, slotHours, slotsOn, type ReadyLine, type ReadySo } from './spx-parcels';

const line = (soItemId: string, over: Partial<ReadyLine> = {}): ReadyLine => ({
  soItemId, itemCode: `PIL-${soItemId}`, description: `Pillow ${soItemId}`, qty: 2, valueSen: 5000, warehouseId: 'wh-a', warehouseName: 'PG Warehouse', ...over,
});
const so = (soNumber: string, lines: ReadyLine[]): ReadySo => ({ soNumber, customerName: 'Tan Mei Ling', phone: '0123456789', address: '12 Jalan ABC, Johor', state: 'Johor', postcode: '81300', problem: null, lines });
const KL = { warehouseId: 'wh-b', warehouseName: 'KL Warehouse' };

describe('measured', () => {
  it.each([['0.1'], ['30.001'], ['0'], [''], ['abc'], ['-2']])('refuses the weight "%s"', (kg) => {
    expect(measured({ kg, size: ['', '', ''] })).toEqual({ problem: 'Weight required, over 0.1 and up to 30 kg' });
  });
  it('gives grams and millimetres, and takes a comma', () => {
    expect(measured({ kg: '1,25', size: ['40', '30.5', '125'] })).toEqual({ weightG: 1250, lengthMm: 400, widthMm: 305, heightMm: 1250 });
    expect(measured({ kg: '30', size: ['', ' ', ''] })).toEqual({ weightG: 30000, lengthMm: null, widthMm: null, heightMm: null });
  });
  it('wants all three sides or none, and none too long', () => {
    expect(measured({ kg: '1', size: ['40', '', '10'] })).toHaveProperty('problem', 'Fill in L, W and H, or leave all three empty');
    expect(measured({ kg: '1', size: ['126', '1', '1'] })).toHaveProperty('problem', 'Each side at most 125 cm');
    expect(measured({ kg: '1', size: ['0', '1', '1'] })).toHaveProperty('problem', 'Size must be numbers over 0');
  });
});

describe('the parcels of an SO', () => {
  const two = so('SO-1', [line('a'), line('b', KL), line('c')]);
  it('start as one parcel for each warehouse', () => {
    expect(plansFor([two])[0]!.parcels.map((p) => p.lineIds)).toEqual([['a', 'c'], ['b']]);
  });
  it('move, add and remove, but never lose goods', () => {
    let plans = editPlans(plansFor([two]), { t: 'add', soNumber: 'SO-1' });
    plans = editPlans(plans, { t: 'move', soNumber: 'SO-1', soItemId: 'c', to: 2 });
    expect(plans[0]!.parcels.map((p) => p.lineIds)).toEqual([['a'], ['b'], ['c']]);
    plans = editPlans(plans, { t: 'remove', soNumber: 'SO-1', key: 2 });
    expect(plans[0]!.parcels).toHaveLength(3);
    plans = editPlans(plans, { t: 'move', soNumber: 'SO-1', soItemId: 'c', to: 0 });
    expect(parcelProblem(two, plans[0]!.parcels[2]!)).toBe('No items - remove this parcel');
    plans = editPlans(plans, { t: 'remove', soNumber: 'SO-1', key: 2 });
    expect(plans[0]!.parcels.map((p) => p.lineIds)).toEqual([['a', 'c'], ['b']]);
  });
  it('refuse goods of two warehouses in one parcel', () => {
    const plans = editPlans(plansFor([two]), { t: 'move', soNumber: 'SO-1', soItemId: 'b', to: 0 });
    expect(parcelProblem(two, plans[0]!.parcels[0]!)).toMatch(/^Items from 2 warehouses/);
  });
  it('become the body of the contract once every weight is right', () => {
    let plans = plansFor([two]);
    expect(plansProblem(plans)).toBe('Check every parcel first.');
    for (const key of [0, 1]) plans = editPlans(plans, { t: 'measure', soNumber: 'SO-1', key, to: { kg: '1.5' } });
    expect(plansProblem(plans)).toBeNull();
    expect(newParcels(plans)).toEqual([
      { warehouseId: 'wh-a', lines: [{ soItemId: 'a', qty: 2 }, { soItemId: 'c', qty: 2 }], details: { returnWarehouseId: 'wh-a', weightG: 1500, lengthMm: null, widthMm: null, heightMm: null, declaredValueSen: 10000 } },
      { warehouseId: 'wh-b', lines: [{ soItemId: 'b', qty: 2 }], details: { returnWarehouseId: 'wh-b', weightG: 1500, lengthMm: null, widthMm: null, heightMm: null, declaredValueSen: 5000 } },
    ]);
  });
  it('stop at 100 parcels', () => {
    expect(plansProblem(plansFor(Array.from({ length: 101 }, (_, i) => so(`SO-${i}`, [line(`x${i}`)]))))).toMatch(/^At most 100 parcels/);
  });
});

describe('pickup slots', () => {
  const slots = [
    { start: '2026-12-29T02:00:00.000Z', end: '2026-12-29T05:00:00.000Z' }, { start: '2026-12-29T06:00:00.000Z', end: '2026-12-29T11:00:00.000Z' },
    { start: '2026-12-30T02:00:00.000Z', end: '2026-12-30T11:00:00.000Z' },
  ];
  it('are grouped by Malaysian day', () => {
    expect(slotDays(slots)).toEqual(['2026/12/29', '2026/12/30']);
    expect(slotsOn(slots, '2026/12/29').map(slotHours)).toEqual(['10:00 - 13:00', '14:00 - 19:00']);
  });
});

describe('findReady', () => {
  it('looks at the SO number, customer, phone and items', () => {
    const list = [so('SO-1', [line('a')]), { ...so('SO-2', [line('b')]), customerName: null, phone: null }];
    expect(findReady(list, ' mei ').map((s) => s.soNumber)).toEqual(['SO-1']);
    expect(findReady(list, 'pillow b').map((s) => s.soNumber)).toEqual(['SO-2']);
    expect(findReady(list, '')).toHaveLength(2);
  });
});
