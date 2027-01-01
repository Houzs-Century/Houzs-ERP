import { describe, expect, test } from 'vitest';
import { codesWithoutModel, sofasOf, type VpDeliveryLine } from './vp-delivery-sofas';

const M = '22222222-2222-4222-8222-222222222222';
const line = (itemCode: string, more: Partial<VpDeliveryLine> = {}): VpDeliveryLine => ({
  itemCode, modelId: M, modelCode: 'Demo', orderNo: 'SO-1', seatSize: '28', fabricCode: 'XX-001', colour: 'XX-001 Sand', leg: '6"', ...more,
});
const at = (cellIndex: number, x: number, y = 0, rot = 0) => ({ buildKey: 'build-1', cellIndex, x, y, rot });
const layouts = (lines: VpDeliveryLine[]) => sofasOf(lines).map((s) => s.layout);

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

  test('without a plan, LHF and RHF decide', () => {
    expect(layouts([line('DEMO-2A(RHF)'), line('DEMO-L(LHF)'), line('DEMO-1NA')])).toEqual(['L + 1NA + 2A']);
  });

  test('a part that lost its build goes back to the only sofa of its model', () => {
    expect(layouts([line('DEMO-2A(LHF)'), line('DEMO-1B(RHF)'), line('DEMO-CNR', at(1, 0))])).toEqual(['2A + CNR + 1B']);
    expect(layouts([line('DEMO-2S', at(0, 0)), line('DEMO-HEADREST')])).toEqual(['2S + HEADREST']);
  });

  test('two sofas stay two: of one model, of two models, and of two orders', () => {
    expect(layouts([line('DEMO-1A(LHF)', at(0, 0)), line('DEMO-2A(RHF)', at(1, 105)), line('DEMO-2S', { ...at(0, 0), buildKey: 'build-2' })])).toEqual(['1A + 2A', '2S']);
    expect(sofasOf([line('DEMO-2S'), line('OTHER-3S', { modelCode: 'Other' })]).map((s) => s.modelCode)).toEqual(['Demo', 'Other']);
    expect(layouts([line('DEMO-2S', at(0, 0)), line('DEMO-3S', { ...at(0, 0), orderNo: 'SO-2' })])).toEqual(['2S', '3S']);
  });

  test('two seat sizes in one sofa read left to right', () => {
    expect(sofasOf([line('DEMO-2A(RHF)', { seatSize: '24' }), line('DEMO-L(LHF)', { seatSize: '30' }), line('DEMO-1NA', { seatSize: '24' })])[0]!.seatSize).toBe('30/24');
  });

  test('colour is the name alone, and blank when the ERP holds only a code', () => {
    const colour = (c: string | undefined) => sofasOf([line('DEMO-2S', { colour: c })])[0]!.colour;
    expect(['XX-001 Sand', 'Sand', 'xx-001 Light Grey', 'XX-001', 'Colour KIV', undefined].map(colour)).toEqual(['Sand', 'Sand', 'Light Grey', '', '', '']);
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
