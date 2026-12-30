import { describe, expect, it } from 'vitest';
import { OWN_PARCEL, addressQuestion, editPlans, findReady, measured, newParcels, parcelChoices, parcelProblem, plannedParcels, plansFor, plansProblem, slotDays, slotHours, slotsOn, splitBySo, withAddressOf, type ReadyLine, type ReadySo } from './spx-parcels';

const line = (soItemId: string, over: Partial<ReadyLine> = {}): ReadyLine => ({
  soItemId, itemCode: `PIL-${soItemId}`, description: `Pillow ${soItemId}`, qty: 2, valueSen: 5000, warehouseId: 'wh-a', warehouseName: 'PG Warehouse', ...over,
});
const so = (soNumber: string, lines: ReadyLine[]): ReadySo => ({ soNumber, customer: 'code:C-1', customerName: 'Tan Mei Ling', phone: '0123456789', address: '12 Jalan ABC, Johor', state: 'Johor', postcode: '81300', addressStatus: null, problem: null, lines });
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
    plans = editPlans(plans, { t: 'move', soItemId: 'c', to: 2 });
    expect(plans[0]!.parcels.map((p) => p.lineIds)).toEqual([['a'], ['b'], ['c']]);
    plans = editPlans(plans, { t: 'remove', key: 2 });
    expect(plans[0]!.parcels).toHaveLength(3);
    plans = editPlans(plans, { t: 'move', soItemId: 'c', to: 0 });
    expect(parcelProblem(plans, plans[0]!.parcels[2]!)).toBe('No items - remove this parcel');
    plans = editPlans(plans, { t: 'remove', key: 2 });
    expect(plans[0]!.parcels.map((p) => p.lineIds)).toEqual([['a', 'c'], ['b']]);
  });
  it('refuse goods of two warehouses in one parcel', () => {
    const plans = editPlans(plansFor([two]), { t: 'move', soItemId: 'b', to: 0 });
    expect(parcelProblem(plans, plans[0]!.parcels[0]!)).toMatch(/^Items from 2 warehouses/);
  });
  it('become the body of the contract once every weight is right', () => {
    let plans = plansFor([two]);
    expect(plansProblem(plans)).toBe('Check every parcel first.');
    for (const key of [0, 1]) plans = editPlans(plans, { t: 'measure', key, to: { kg: '1.5' } });
    expect(plansProblem(plans)).toBeNull();
    expect(newParcels(plans)).toEqual([
      { warehouseId: 'wh-a', lines: [{ soItemId: 'a', qty: 2 }, { soItemId: 'c', qty: 2 }], details: { returnWarehouseId: 'wh-a', weightG: 1500, lengthMm: null, widthMm: null, heightMm: null, declaredValueSen: 10000 } },
      { warehouseId: 'wh-b', lines: [{ soItemId: 'b', qty: 2 }], details: { returnWarehouseId: 'wh-b', weightG: 1500, lengthMm: null, widthMm: null, heightMm: null, declaredValueSen: 5000 } },
    ]);
  });
  it('stop at 100 parcels', () => {
    expect(plansProblem(plansFor(Array.from({ length: 101 }, (_, i) => so(`SO-${i}`, [line(`x${i}`)]))))).toMatch(/^At most 100 parcels/);
  });
  it('stop at 200 items, the most the ERP takes in one request', () => {
    const withLines = (n: number) => plansProblem(plansFor(Array.from({ length: n / 4 }, (_, i) => so(`SO-${i}`, ['a', 'b', 'c', 'd'].map((x) => line(`${x}${i}`))))));
    expect(withLines(200)).toBe('Check every parcel first.');
    expect(withLines(204)).toBe('At most 200 items at a time. Untick some SOs.');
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

describe('two SOs in one parcel', () => {
  const at = (soItemId: string, warehouseId: string | null): ReadyLine => ({ soItemId, itemCode: soItemId, description: null, qty: 1, valueSen: 1000, warehouseId, warehouseName: warehouseId });
  const one = so('SO-1', [at('a', 'PG')]);
  const twoLines = so('SO-2', [at('b', 'PG'), at('c', 'KL')]);
  const start = () => plansFor([twoLines, one]);
  const shared = () => editPlans(start(), { t: 'move', soItemId: 'a', to: 0 });
  const labels = (plans: ReturnType<typeof start>, i: number, line: number) => parcelChoices(plans, plans[i]!, plans[i]!.so.lines[line]!).map((c) => c.label);

  it('offers only parcels of the same customer that leave from the same warehouse', () => {
    expect(labels(start(), 1, 0)).toEqual(['1', 'With SO-2, parcel 1']);
    expect(labels(start(), 0, 1)).toEqual(['1', '2']);
    const other = plansFor([twoLines, { ...one, customer: 'code:C-2' }]);
    expect(labels(other, 1, 0)).toEqual(['1']);
    const nowhere = plansFor([so('SO-3', [at('x', null)]), so('SO-4', [at('y', null)])]);
    expect(labels(nowhere, 0, 0)).toEqual(['1']);
  });
  it('drops the parcel an SO no longer needs, and gives it one again when the item comes back', () => {
    const plans = shared();
    expect(plans.map((p) => p.parcels.map((x) => x.lineIds))).toEqual([[['b', 'a'], ['c']], []]);
    expect(labels(plans, 1, 0)).toEqual(['Own parcel', 'With SO-2, parcel 1']);
    const back = editPlans(plans, { t: 'move', soItemId: 'a', to: OWN_PARCEL });
    expect(back.map((p) => p.parcels.map((x) => x.lineIds))).toEqual([[['b'], ['c']], [['a']]]);
  });
  it('still lists the parcel an item is in when goods from a second warehouse join it', () => {
    const plans = editPlans(shared(), { t: 'move', soItemId: 'c', to: 0 });
    expect(labels(plans, 1, 0)).toEqual(['Own parcel', 'With SO-2, parcel 1']);
  });
  it('asks the weight again when goods of another SO join or leave a parcel', () => {
    const weighed = editPlans(start(), { t: 'measure', key: 0, to: { kg: '1.5', size: ['10', '10', '10'] } });
    const joined = editPlans(weighed, { t: 'move', soItemId: 'a', to: 0 });
    expect(joined[0]!.parcels[0]).toMatchObject({ lineIds: ['b', 'a'], kg: '', size: ['', '', ''] });
    const left = editPlans(editPlans(joined, { t: 'measure', key: 0, to: { kg: '4.5' } }), { t: 'move', soItemId: 'a', to: OWN_PARCEL });
    expect(left[0]!.parcels[0]).toMatchObject({ lineIds: ['b'], kg: '' });
  });
  it('shows a parcel on the SO whose goods are left in it', () => {
    const plans = editPlans(editPlans(shared(), { t: 'measure', key: 0, to: { kg: '2' } }), { t: 'move', soItemId: 'b', to: 1 });
    expect(plans.map((p) => p.parcels.map((x) => [x.lineIds, x.kg]))).toEqual([[[['c', 'b'], '']], [[['a'], '']]]);
  });
  it('uses the first SO of the parcel until staff pick one, and forgets the pick when the goods change', () => {
    const plans = shared();
    expect(plannedParcels(plans)[0]).toMatchObject({ shipTo: { soNumber: 'SO-1' }, sos: [{ soNumber: 'SO-1' }, { soNumber: 'SO-2' }] });
    const weighed = [0, 1].reduce((now, key) => editPlans(now, { t: 'measure', key, to: { kg: '1' } }), withAddressOf(plans, 0, 'SO-2'));
    const sent = newParcels(weighed);
    expect(sent[0]).toMatchObject({ addressSoNumber: 'SO-2', lines: [{ soItemId: 'a' }, { soItemId: 'b' }], details: { declaredValueSen: 2000 } });
    expect(sent[1]).not.toHaveProperty('addressSoNumber');
    const changed = editPlans(weighed, { t: 'move', soItemId: 'a', to: OWN_PARCEL });
    expect(changed.flatMap((p) => p.parcels).every((p) => p.addressSo === null)).toBe(true);
  });
  it('gives each SO its own parcel without a weight, and leaves the others alone', () => {
    const plans = [0, 1].reduce((now, key) => editPlans(now, { t: 'measure', key, to: { kg: '1' } }), shared());
    expect(splitBySo(plans, 0).map((p) => p.parcels.map((x) => [x.lineIds, x.kg]))).toEqual([[[['c'], '1'], [['b'], '']], [[['a'], '']]]);
  });
  it('finds the parcel a refusal asks about, and nothing in any other refusal', () => {
    const addresses = [{ soNumber: 'SO-1' }, { soNumber: 'SO-2' }];
    expect(addressQuestion({ answer: { addressesDiffer: { index: 0, addresses } } }, shared())).toEqual({ key: 0, items: 'a x1, b x1', addresses });
    for (const other of [null, new Error('x'), { answer: null }, { answer: {} }, { answer: { addressesDiffer: null } }, { answer: { addressesDiffer: { index: 9, addresses } } }]) {
      expect(addressQuestion(other, shared())).toBeNull();
    }
  });
});
