import { describe, expect, test } from 'vitest';
import { findModule, moduleFootprint, type Rot } from '../shared/sofa-build';
import { oneShotSofaCode, remarkSlug } from '../shared/one-shot-sku';
import { codesWithoutModel, sofasOf, type VpDeliveryLine } from './vp-delivery-sofas';

const M = '22222222-2222-4222-8222-222222222222';
const line = (itemCode: string, more: Partial<VpDeliveryLine> = {}): VpDeliveryLine => ({
  itemCode, qty: 1, modelId: M, modelCode: 'Demo', orderNo: 'SO-1', seatSize: '28', fabricCode: 'XX-001', colour: 'XX-001 Sand', leg: '6"', ...more,
});
const at = (cellIndex: number, x: number, y = 0, rot = 0) => ({ buildKey: 'build-1', cellIndex, x, y, rot });
const layouts = (lines: VpDeliveryLine[]) => sofasOf(lines).map((s) => s.layout);

function cornerAsThePosDrawsIt(wingDown: string[], toTheRight: string[], seat: string): VpDeliveryLine[] {
  const size = (id: string, rot: Rot) => moduleFootprint(findModule(id)!, rot, seat);
  const placed: Array<[string, number, number, Rot]> = [['CNR', 0, 0, 0]];
  let y = size('CNR', 0).h;
  for (const id of wingDown) { placed.push([id, 0, y, 270]); y += size(id, 270).h; }
  let x = size('CNR', 0).w;
  for (const id of toTheRight) { placed.push([id, x, 0, 0]); x += size(id, 0).w; }
  return placed.map(([id, px, py, rot], i) => line(`DEMO-${id}`, { buildKey: 'build-1', cellIndex: i, x: px, y: py, rot, seatSize: seat }));
}

describe('the sofas of a delivery', () => {
  test('one sofa, left to right, however the lines were typed', () => {
    expect(sofasOf([line('DEMO-L(RHF)', at(1, 178)), line('DEMO-2A(LHF)', at(0, 0))])).toEqual([{
      modelId: M, modelCode: 'Demo', layout: '2A + L', parts: ['2A(LHF)', 'L(RHF)'],
      seatSize: '28', fabricCode: 'XX-001', colour: 'Sand', leg: '6"', specials: [],
    }]);
  });

  test('a corner sofa starts at its left arm, which stands at the same x as the corner', () => {
    expect(layouts([line('DEMO-CNR', at(1, 0)), line('DEMO-2A(RHF)', at(2, 105)), line('DEMO-1B(LHF)', at(0, 0, 95, 270))])).toEqual(['1B + CNR + 2A']);
  });

  test.each(['24', '28', '30'])('a seat without arms on the left wing stays before the corner, seat %s', (seat) => {
    expect(layouts(cornerAsThePosDrawsIt(['1NA', '1A(LHF)'], ['2A(RHF)'], seat))).toEqual(['1A + 1NA + CNR + 2A']);
    expect(layouts(cornerAsThePosDrawsIt(['1NA', '1A(LHF)'], ['1NA', '2A(RHF)'], seat))).toEqual(['1A + 1NA + CNR + 1NA + 2A']);
    expect(layouts(cornerAsThePosDrawsIt(['2A(LHF)'], ['1NA', '1A(RHF)'], seat))).toEqual(['2A + CNR + 1NA + 1A']);
  });

  test('without a plan, LHF and RHF decide', () => {
    expect(layouts([line('DEMO-2A(RHF)'), line('DEMO-L(LHF)'), line('DEMO-1NA')])).toEqual(['L + 1NA + 2A']);
  });

  test('a part that lost its build goes back to the only sofa of its model', () => {
    expect(layouts([line('DEMO-2A(LHF)'), line('DEMO-1B(RHF)'), line('DEMO-CNR', at(1, 0))])).toEqual(['2A + CNR + 1B']);
    expect(layouts([line('DEMO-2S', at(0, 0)), line('DEMO-HEADREST')])).toEqual(['2S + HEADREST']);
  });

  test('a part that lost its order is still in its sofa', () => {
    expect(layouts([line('DEMO-2A(LHF)', at(0, 0)), line('DEMO-L(RHF)', { ...at(1, 178), orderNo: undefined })])).toEqual(['2A + L']);
    expect(layouts([line('DEMO-2S', at(0, 0)), line('DEMO-3S', { ...at(0, 0), orderNo: 'SO-2' }), line('DEMO-1S', { ...at(0, 0), orderNo: undefined })])).toEqual(['2S', '3S', '1S']);
  });

  test('two sofas stay two: of one model, of two models, and of two orders', () => {
    expect(layouts([line('DEMO-1A(LHF)', at(0, 0)), line('DEMO-2A(RHF)', at(1, 105)), line('DEMO-2S', { ...at(0, 0), buildKey: 'build-2' })])).toEqual(['1A + 2A', '2S']);
    expect(sofasOf([line('DEMO-2S'), line('OTHER-3S', { modelCode: 'Other' })]).map((s) => s.modelCode)).toEqual(['Demo', 'Other']);
    expect(layouts([line('DEMO-2S', at(0, 0)), line('DEMO-3S', { ...at(0, 0), orderNo: 'SO-2' })])).toEqual(['2S', '3S']);
  });

  test('typed in the ERP without a build: each whole sofa is its own, and each fabric is its own', () => {
    expect(sofasOf([line('DEMO-3S'), line('DEMO-2S', { seatSize: '24' })]).map((s) => [s.layout, s.seatSize])).toEqual([['3S', '28'], ['2S', '24']]);
    const grey = { fabricCode: 'XX-002', colour: 'XX-002 Grey' };
    expect(sofasOf([line('DEMO-2A(LHF)'), line('DEMO-L(RHF)'), line('DEMO-L(LHF)', grey), line('DEMO-2A(RHF)', grey)]).map((s) => [s.layout, s.colour])).toEqual([['2A + L', 'Sand'], ['L + 2A', 'Grey']]);
    expect(layouts([line('DEMO-2S'), line('DEMO-1A(LHF)'), line('DEMO-1A(RHF)')])).toEqual(['2S', '1A + 1A']);
  });

  test('quantity counts: the same sofa twice is two, and two seats in one sofa are both there', () => {
    expect(layouts([line('DEMO-3S', { qty: 2 })])).toEqual(['3S', '3S']);
    expect(layouts([line('DEMO-2A(LHF)', { ...at(0, 0), qty: 2 }), line('DEMO-L(RHF)', { ...at(1, 178), qty: 2 })])).toEqual(['2A + L', '2A + L']);
    expect(layouts([line('DEMO-1A(LHF)'), line('DEMO-1NA', { qty: 2 }), line('DEMO-1A(RHF)')])).toEqual(['1A + 1NA + 1NA + 1A']);
    expect(layouts(cornerAsThePosDrawsIt(['1NA', '1A(LHF)'], ['1NA', '2A(RHF)'], '28').map((l) => ({ ...l, qty: 2 })))).toEqual(['1A + 1NA + CNR + 1NA + 2A', '1A + 1NA + CNR + 1NA + 2A']);
  });

  test('a one-off code leaves without the remark it was made from', () => {
    const code = (part: string) => oneShotSofaCode('DEMO', part, remarkSlug('Mdm Private 012-0000000 call before'), 2);
    expect(code('1A(P)(LHF)')).toContain('PRIVATE');
    const sent = sofasOf([line(code('1A(P)(LHF)')), line(code('L(RHF)')), line(code('2S'), { orderNo: 'SO-2' })]);
    expect(sent.map((s) => s.parts)).toEqual([['1A(P)(LHF)', 'L(RHF)'], ['2S']]);
    expect(JSON.stringify(sent)).not.toMatch(/PRIVATE|0000000|MDM/i);
  });

  test('two seat sizes in one sofa read left to right', () => {
    expect(sofasOf([line('DEMO-2A(RHF)', { seatSize: '24' }), line('DEMO-L(LHF)', { seatSize: '30' }), line('DEMO-1NA', { seatSize: '24' })])[0]!.seatSize).toBe('30/24');
  });

  test('colour is the name alone, and blank when the ERP holds only a code', () => {
    const colour = (c: string | undefined) => sofasOf([line('DEMO-2S', { colour: c })])[0]!.colour;
    expect(['XX-001 Sand', 'Sand', 'xx-001 Light Grey', 'XX-001', 'Colour KIV', 'TBC', undefined].map(colour)).toEqual(['Sand', 'Sand', 'Light Grey', '', '', '', '']);
    expect(['YY-12 Sand', 'XX-0011 Sand', 'YY-12', 'XX-001 Sand [superseded by XX-002 on 2026-08-11]', 'Off-White'].map(colour)).toEqual(['Sand', 'Sand', '', 'Sand', 'Off-White']);
    expect(sofasOf([line('DEMO-2S', { fabricCode: 'KS 16', colour: 'KS 16 Sand' })])[0]!.colour).toBe('Sand');
  });

  test('a leg nobody chose is blank, and inch marks read the same', () => {
    const leg = (l: string | undefined) => sofasOf([line('DEMO-2S', { leg: l })])[0]!.leg;
    expect(['DEFAULT', undefined, '6.5”', '2"'].map(leg)).toEqual(['', '', '6.5"', '2"']);
  });

  test('a code with no model goes with the front of its code, and is named', () => {
    const lines = [line('NEWONE-2S', { modelId: undefined, modelCode: undefined, specials: ['Latex Seat'] })];
    expect(sofasOf(lines)[0]).toMatchObject({ modelId: null, modelCode: 'NEWONE', specials: ['Latex Seat'] });
    expect(codesWithoutModel(lines)).toEqual(['NEWONE-2S']);
    expect(sofasOf([])).toEqual([]);
  });
});
