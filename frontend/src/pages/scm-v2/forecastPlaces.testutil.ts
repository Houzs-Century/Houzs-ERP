/* A made-up company that sells at fairs and in two showrooms, North and South (new: nothing sold there yet), with its 3-month
   averages, in sen: what the tests of the Forecast's Performance view told apart by place (owner 2026-12-28) are drawn on. */
import type { ForecastAccount, ForecastDepartments, ForecastPlaces } from '../../vendor/shared/forecast-pnl';

export const PLACE_ACCOUNTS: ForecastAccount[] = [
  { code: '500-0001', name: 'BEDDING', section: 'SALES', type: 'INCOME' },
  { code: '500-0003', name: 'SOFA', section: 'SALES', type: 'INCOME' },
  { code: '503-0000', name: 'SERVICE', section: 'SALES', type: 'INCOME' },
  { code: '509-0000', name: 'DEPOSITS', section: 'SALES', type: 'INCOME' },
  { code: '601-0001', name: 'PURCHASE BEDDING', section: 'COST OF GOODS SOLD', type: 'EXPENSE', basis: ['500-0001'], purchase: true },
  { code: '601-0003', name: 'PURCHASE SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE', basis: ['500-0003'], purchase: true },
  { code: '900-A014', name: 'ADVERTISING', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-N001', name: 'NEW LINE', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-R032', name: 'RENTAL FAIRS', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-R044', name: 'RENTAL OFFICE', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-R048', name: 'RENTAL NORTH', section: 'EXPENSES', type: 'EXPENSE' },
];

export const PLACES: ForecastPlaces = {
  opex: null,
  sell: ['exhibition', '11', '12'], fairs: 'exhibition', others: 'others', department: 'showroom', service: ['503-0000'],
  groups: {
    mattress: { sales: '500-0001', cost: '601-0001' }, bedframe: { sales: '500-0001', cost: '601-0001' },
    sofa: { sales: '500-0003', cost: '601-0003' }, service: { sales: '503-0000', cost: '601-0001' },
  },
};

const paid = (payer: string) => ({ id: 'charge:ga', label: 'G&A share', payer, payee: 'ga', bp: 800, averageSen: 0 });
export const PLACE_DEPTS: ForecastDepartments = {
  months: ['2026-09', '2026-10', '2026-11'],
  columns: [
    { key: 'exhibition', label: 'Exhibition' }, { key: '11', label: 'North' }, { key: '12', label: 'South' }, { key: 'others', label: 'Others' },
    { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' },
  ],
  selling: 'exhibition', setupDismantle: null,
  lines: {
    '500-0001': { exhibition: 3_000_000, 11: 2_000_000 }, '500-0003': { exhibition: 5_000_000, 11: 10_000_000 }, '503-0000': { 11: 400_000 },
    '601-0001': { exhibition: 1_500_000, 11: 1_200_000 }, '601-0003': { exhibition: 3_000_000, 11: 4_500_000 },
    '900-A014': { exhibition: 200_000, others: 600_000 }, '900-R032': { exhibition: 900_000 }, '900-R044': { ga: 120_000 }, '900-R048': { 11: 800_000 },
  },
  homes: { '900-N001': 'others', '900-R032': 'others', '900-R044': 'ga', '900-R048': '11' },
  figures: [], between: [...PLACES.sell, PLACES.others].map(paid), salesShares: {}, rebates: [], places: PLACES,
};
