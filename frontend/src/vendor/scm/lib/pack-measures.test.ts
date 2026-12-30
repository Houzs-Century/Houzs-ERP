import { describe, expect, it } from 'vitest';
import { fillFor, measureNote, parsePackKg, parsePackSize, refilled, type ItemMeasures } from './pack-measures';
import { editPlans, parcelWords, plansFor, plansProblem, type ReadySo } from './spx-parcels';

const goods = (itemCode: string, qty: number, m: ItemMeasures = {}) => ({ itemCode, description: `${itemCode} name`, qty, ...m });
const pack = { weightG: 1400, sizeMm: [600, 400, 145] as const };
const last = { doNumber: 'DO-42', at: '2026-12-28T02:00:00Z', qty: 1, weightG: 1100, sizeMm: [500, 300, 120] as const };

describe('fillFor', () => {
  it('takes the product first, and its size only for one piece', () => {
    expect(fillFor([goods('P', 1, { pack, last })])).toMatchObject({ kg: '1.40', size: ['60', '40', '14.5'], words: 'Weight and size from product data' });
    expect(fillFor([goods('P', 2, { pack })])).toMatchObject({ kg: '2.80', size: ['', '', ''], words: 'Weight from product data: 2 x 1.40 kg' });
  });
  it('uses the last parcel when the product has no weight, with its size only for the same goods', () => {
    expect(fillFor([goods('P', 1, { pack: null, last })])).toMatchObject({ kg: '1.10', size: ['50', '30', '12'], words: 'Same as last time: DO-42, 2026/12/28' });
    expect(fillFor([goods('P', 3, { last })])).toMatchObject({ kg: '3.30', size: ['', '', ''], words: 'Weight from last time: 3 x 1.10 kg' });
  });
  it('gives back the exact weight of the same goods on two SO lines', () => {
    const was = { ...last, qty: 3, weightG: 1000 };
    expect(fillFor([goods('P', 1, { last: was }), goods('P', 2, { last: was })])).toMatchObject({ kg: '1.00', words: 'Same as last time: DO-42, 2026/12/28' });
  });
  it('adds up several items, and fills nothing when one of them is unknown', () => {
    expect(fillFor([goods('P', 1, { pack }), goods('Q', 2, { last })])).toMatchObject({ kg: '3.60', size: ['', '', ''], words: 'Weight from product data and last time' });
    expect(fillFor([goods('P', 1, { pack }), goods('Q', 2)])).toMatchObject({ kg: '', unknown: ['Q name'] });
    expect(fillFor([])).toMatchObject({ kg: '', unknown: [] });
  });
});

describe('the numbers of a parcel', () => {
  it('say where they come from', () => {
    const one = [goods('P', 1, { pack })];
    expect(measureNote(fillFor(one), one)).toEqual({ tone: 'filled', text: 'Weight and size from product data' });
    expect(measureNote({ kg: '1.40', size: ['1', '2', '3'] }, one)).toEqual({ tone: 'filled', text: 'Weight from product data, size typed by you' });
    expect(measureNote({ kg: '9', size: ['', '', ''] }, one)).toEqual({ tone: 'typed', text: 'Typed by you' });
    expect(measureNote({ kg: '', size: ['', '', ''] }, one)).toBeNull();
    expect(measureNote({ kg: '', size: ['', '', ''] }, [goods('Q', 1)])).toEqual({ tone: 'missing', text: 'No weight yet for Q name. Weigh the parcel.' });
  });
  it('are filled in anew when the goods change, unless staff typed them', () => {
    const before = [goods('P', 1, { pack })];
    const after = [goods('P', 1, { pack }), goods('Q', 1, { last })];
    expect(refilled(fillFor(before), before, after)).toEqual({ kg: '2.50', size: ['', '', ''] });
    expect(refilled({ kg: '9', size: ['1', '2', '3'] }, before, after)).toEqual({ kg: '9', size: ['1', '2', '3'] });
  });
  it('make a parcel ready at once, and name the goods without a weight only once', () => {
    const line = (id: string, m: ItemMeasures) => ({ ...goods(id, 1, m), soItemId: id, valueSen: 100, warehouseId: 'w', warehouseName: 'W' });
    const so = (soNumber: string, lines: ReadySo['lines']): ReadySo => ({ soNumber, customer: 'c', customerName: 'T', phone: '1', address: 'a', state: null, postcode: null, addressStatus: null, problem: null, lines });
    const ready = plansFor([so('SO-1', [line('P', { pack })])]);
    expect(plansProblem(ready)).toBeNull();
    const plans = plansFor([so('SO-1', [line('P', { pack }), line('Q', {})])]);
    expect(plansProblem(plans)).toBe('Check every parcel first.');
    expect(parcelWords(plans, plans[0]!.parcels[0]!)).toMatchObject({ problem: null, badWeight: true, note: { tone: 'missing' } });
    const split = editPlans(editPlans(plans, { t: 'add', soNumber: 'SO-1' }), { t: 'move', soItemId: 'Q', to: 1 });
    expect(split[0]!.parcels.map((p) => p.kg)).toEqual(['1.40', '']);
  });
});

describe('what staff type on the SKU Master', () => {
  it('is a weight over 0, or blank', () => {
    expect(['1.4', '1,405', ' ', '0', 'x', '1001'].map(parsePackKg)).toEqual([1400, 1405, null, undefined, undefined, undefined]);
  });
  it('is three sides, or none', () => {
    expect(parsePackSize(['60', '40', '14.5'])).toEqual([600, 400, 145]);
    expect(parsePackSize(['', ' ', ''])).toBeNull();
    expect(parsePackSize(['60', '', '14'])).toBeUndefined();
    expect(parsePackSize(['60', '0', '14'])).toBeUndefined();
  });
});
