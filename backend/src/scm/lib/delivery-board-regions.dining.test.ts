import { describe, expect, it } from 'vitest';
import { regionConfigFromRows, regionsWithDining, withDiningRegion, DINING_REGION } from './delivery-board-regions';

describe('delivery board DINING bucket (owner 2026-12-16)', () => {
  it('a dining-only order shows only under DINING', () => {
    expect(regionsWithDining(['KL'], ['dining', 'dining'])).toEqual([DINING_REGION]);
  });

  it('dining with service, accessory, fabric accessory or others lines still shows only under DINING', () => {
    expect(regionsWithDining(['NORTHERN'], ['dining', 'service'])).toEqual([DINING_REGION]);
    expect(regionsWithDining(['SG'], ['DINING', 'accessory', 'fabric_accessory', 'others', null])).toEqual([DINING_REGION]);
  });

  it('dining with a sofa, bedframe or mattress line shows under its state region and DINING', () => {
    expect(regionsWithDining(['KL'], ['dining', 'sofa'])).toEqual(['KL', DINING_REGION]);
    expect(regionsWithDining(['SOUTHERN'], ['bedframe', 'dining'])).toEqual(['SOUTHERN', DINING_REGION]);
    expect(regionsWithDining(['EM'], ['dining', 'mattress', 'service'])).toEqual(['EM', DINING_REGION]);
  });

  it('an order with no dining line keeps its state regions', () => {
    expect(regionsWithDining(['KL'], ['sofa', 'service'])).toEqual(['KL']);
    expect(regionsWithDining(['EM'], [])).toEqual(['EM']);
  });

  it('the DINING chip comes right after Singapore and is a known filter code', () => {
    const cfg = withDiningRegion(regionConfigFromRows(
      [
        { id: 'a', code: 'KL', name: 'KL/SEL' }, { id: 'b', code: 'EM', name: 'East Malaysia' },
        { id: 'c', code: 'SG', name: 'Singapore' }, { id: 'd', code: 'ZZ', name: 'Later' },
      ],
      [],
    ));
    expect(cfg.regions.map((r) => r.key)).toEqual(['KL', 'EM', 'SG', DINING_REGION, 'ZZ']);
    expect(cfg.validCodes.has(DINING_REGION)).toBe(true);
  });

  it('without Singapore the DINING chip goes last, and it is never added twice', () => {
    const once = withDiningRegion(regionConfigFromRows([{ id: 'a', code: 'KL', name: 'KL/SEL' }], []));
    expect(withDiningRegion(once).regions.map((r) => r.key)).toEqual(['KL', DINING_REGION]);
  });
});
