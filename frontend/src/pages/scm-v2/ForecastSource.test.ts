import { describe, expect, test } from 'vitest';
import { linesBehind } from './ForecastSource';
import type { ShowroomParts } from './forecastShowrooms';

const PARTS: ShowroomParts = { key: 'showroom', label: 'Showroom', units: [{ key: '11', label: 'North' }, { key: '12', label: 'South' }, { key: 'others', label: 'Others' }] };
const GROUPS = {
  mattress: { sales: '500-0001', cost: '601-0001' }, bedframe: { sales: '500-0001', cost: '601-0001' }, sofa: { sales: '500-0003', cost: '601-0003' },
};
const at = (over: Partial<Parameters<typeof linesBehind>[0]>) => linesBehind({
  basis: 'performance', dept: 'ga', block: 'expenses', home: 'expenses', key: '900-R044', months: ['2026-09', '2026-10', '2026-11'], groups: GROUPS, parts: PARTS, ticked: [], ...over,
});
const OVER = { basis: 'performance', from: '2026-09-01', to: '2026-11-30' };
const trade = (key: string, home: 'tradingIncome' | 'costOfSales', over: Partial<Parameters<typeof linesBehind>[0]> = {}) => at({ dept: 'all', key, home, block: home, ...over });

describe('linesBehind: which lines of the Department P&L are behind a figure of the forecast', () => {
  test("a department's, or the whole company's on All departments; what has no department is read there too", () => {
    expect(at({})).toEqual({ ...OVER, view: 'dept', d: 'ga', block: 'expenses', keys: ['900-R044'], showrooms: null });
    expect(at({ dept: 'all' })).toEqual({ ...OVER, view: 'all', d: 'all', block: 'expenses', keys: ['900-R044'], showrooms: null });
    expect(at({ dept: 'none' })).toMatchObject({ view: 'all', d: 'none' });
    expect(at({ key: 'team:FINANCE' })).toMatchObject({ view: 'ga', d: 'ga', keys: ['team:FINANCE'] });
    expect(at({ months: [] })).toBeNull();
  });

  test("a showroom's, or those ticked added up, under their one department", () => {
    expect(at({ dept: '12' })).toMatchObject({ view: 'dept', d: 'showroom', showrooms: ['12'] });
    expect(at({ dept: 'showroom', ticked: PARTS.units.slice(0, 2) })).toMatchObject({ view: 'dept', d: 'showroom', showrooms: ['11', '12'] });
  });

  test("on orders the sales and the cost of a product's account are its orders', beside what is booked on it", () => {
    expect(trade('500-0001', 'tradingIncome')).toEqual({ ...OVER, view: 'all', d: 'all', block: 'tradingIncome', keys: ['500-0001', 'order:mattress', 'order:bedframe'], showrooms: null });
    expect(trade('601-0003', 'costOfSales', { dept: '11' })).toMatchObject({ view: 'dept', d: 'showroom', block: 'costOfSales', keys: ['601-0003', 'order:sofa'], showrooms: ['11'] });
    expect(trade('601-0009', 'costOfSales', { dept: 'ga' })).toMatchObject({ keys: ['601-0009'] });
    expect(trade('601-0003', 'costOfSales', { groups: null })).toMatchObject({ keys: ['601-0003'] });
  });

  test("none where the layout has a product's account in another block, as the orders would be read there as no sales or cost", () => {
    expect(trade('500-0003', 'tradingIncome', { block: 'otherIncome' })).toBeNull();
    expect(trade('601-0009', 'costOfSales', { block: 'expenses' })).toMatchObject({ block: 'expenses', keys: ['601-0009'] });
  });
});
