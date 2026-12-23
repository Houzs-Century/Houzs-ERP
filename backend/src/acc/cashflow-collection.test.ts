import { describe, expect, it } from 'vitest';
import {
  FAIR_COST_LAG, RATE_MAX_BP, fairCostLabel, fairCostsOfMonth, measureCollection, pctText, ratesOf, ratioBp, typedSalesMonths, validateTypedRates,
} from './cashflow-collection';

/* Owner 2026-12-22: his Cash Flow forecast model. Made-up figures. */
describe('the collection rates', () => {
  it('measures each rate as the money over what it is of, the window added up; nothing to measure against is no rate', () => {
    expect(measureCollection({ from: '2026-09-01', to: '2026-11-30', depositSen: 636_000, ordersSen: 1_000_000, settlementSen: 170_000, salesSen: 500_000 }))
      .toMatchObject({ depositBp: 6360, settlementBp: 3400 });
    expect(measureCollection({ from: '2026-09-01', to: '2026-11-30', depositSen: 5, ordersSen: 0, settlementSen: 5, salesSen: -1 }))
      .toMatchObject({ depositBp: null, settlementBp: null });
    expect(ratioBp(1, 3)).toBe(3333);
    expect(pctText(6360)).toBe('63.6%');
    expect(pctText(5000)).toBe('50.0%');
    expect(pctText(10_655)).toBe('106.6%');
  });

  it("takes a month's typed rate over the measured one, each rate on its own", () => {
    const typed = { '2027-01': { depositBp: 7000, settlementBp: null } };
    const measured = { depositBp: 6360, settlementBp: 3400 };
    expect(ratesOf('2027-01', typed, measured)).toEqual({ depositBp: 7000, depositTyped: true, settlementBp: 3400, settlementTyped: false });
    expect(ratesOf('2027-02', typed, measured)).toEqual({ depositBp: 6360, depositTyped: false, settlementBp: 3400, settlementTyped: false });
    expect(ratesOf('2027-02', typed, null)).toEqual({ depositBp: null, depositTyped: false, settlementBp: null, settlementTyped: false });
    expect(ratesOf('constructor', {}, measured)).toEqual({ depositBp: 6360, depositTyped: false, settlementBp: 3400, settlementTyped: false });
  });

  it('takes a table of typed rates for the months offered, whole basis points from 0 to 200%, a month with neither left out; names the first bad cell', () => {
    const offered = new Set(['2026-12', '2027-01']);
    expect(validateTypedRates({ '2026-12': { depositBp: 0, settlementBp: null }, '2027-01': { depositBp: null } }, offered))
      .toEqual({ ok: true, months: { '2026-12': { depositBp: 0, settlementBp: null } } });
    expect(validateTypedRates({ '2027-01': { depositBp: RATE_MAX_BP, settlementBp: 3400 } }, offered))
      .toEqual({ ok: true, months: { '2027-01': { depositBp: 20_000, settlementBp: 3400 } } });
    expect(validateTypedRates({ '2027-02': { depositBp: 1 } }, offered)).toEqual({ ok: false, cell: '2027-02', reason: 'a month the table offers' });
    expect(validateTypedRates({ '2027-01': { settlementBp: 20_001 } }, offered)).toMatchObject({ ok: false, cell: '2027-01 Settlement %' });
    expect(validateTypedRates({ '2027-01': { depositBp: 12.5 } }, offered)).toMatchObject({ ok: false, cell: '2027-01 Deposit %' });
    expect(validateTypedRates({ '2027-01': { depositBp: '50' } }, offered)).toMatchObject({ ok: false, cell: '2027-01 Deposit %' });
    expect(validateTypedRates({ '2027-01': 5000 }, offered)).toMatchObject({ ok: false, cell: '2027-01' });
    expect(validateTypedRates([], offered)).toMatchObject({ ok: false, cell: 'months' });
    expect(validateTypedRates({}, offered)).toEqual({ ok: true, months: {} });
  });
});

describe("the fairs' costs", () => {
  it('are paid as Finance pays them: rental and event expenses in the month, commission and setup & dismantle transport a month later, booth setup two', () => {
    expect(FAIR_COST_LAG).toEqual({ rental: 0, others: 0, commission: 1, transport_setup_dismantle: 1, setup: 2 });
    expect(fairCostLabel('others')).toBe('Other fair costs');
    expect(fairCostLabel('setup')).toBe('Booth setup');
  });

  const fair = { sales: 1_000_000, service: 10_000, rental: 300_000, setup: 80_000, commission: 50_000, transport_setup_dismantle: 20_000, others: 0, merchandise: 9_000 };

  it("take Project Overview's lines of the month's fairs; a line of nothing and the lines that are not costs are left out", () => {
    expect(fairCostsOfMonth(fair, {}, 1_010_000)).toEqual({ rental: 300_000, setup: 80_000, commission: 50_000, transport_setup_dismantle: 20_000 });
    expect(fairCostsOfMonth({}, {}, 0)).toEqual({});
  });

  it('take what Finance typed over the Performance view: an amount is the line, a % is of the Performance sales, a typed Sales moves the commission', () => {
    const typed = {
      'fair:sales': { exhibition: { amtSen: 1_500_000 } },
      'fair:rental': { exhibition: { amtSen: 250_000 } },
      'fair:others': { exhibition: { bp: 100 } },
    };
    expect(fairCostsOfMonth(fair, typed, 1_510_000)).toEqual({
      rental: 250_000, others: 15_100, setup: 80_000, commission: 75_000, transport_setup_dismantle: 20_000,
    });
    expect(fairCostsOfMonth({ ...fair, sales: 0 }, { 'fair:sales': { exhibition: { amtSen: 1_500_000 } } }, 1_500_000).commission).toBe(50_000);
    expect(fairCostsOfMonth(fair, { 'fair:commission': { exhibition: { amtSen: 0 } } }, 1_010_000).commission).toBeUndefined();
  });
});

describe('the months whose deposits stand on their typed sales (owner 2026-12-22: 「有的话就跟着手打这些」)', () => {
  it('are the months with a sales line typed, for the company or for one department, unless New orders are typed', () => {
    const got = typedSalesMonths({
      horizon: ['2026-12', '2027-01', '2027-02', '2027-03', '2027-04'],
      typed: {
        '2026-12': { '500-0003': { amtSen: 650_000 }, '900-R001': { amtSen: 10 } },
        '2027-01': { '900-R001': { amtSen: 10 } },
        '2027-03': { '500-0001': { amtSen: 50 } },
        '2027-05': { '500-0003': { amtSen: 90 } },
      },
      departments: { '2027-02': { '500-0003': { showroom: { amtSen: 100 } } }, '2027-04': { '500-0003': {}, '900-R001': { showroom: { amtSen: 5 } } } },
      salesCodes: new Set(['500-0001', '500-0003']),
      newOrdersTyped: (m) => m === '2027-03',
    });
    expect([...got].sort()).toEqual(['2026-12', '2027-02']);
  });
});
