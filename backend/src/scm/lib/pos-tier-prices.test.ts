import { describe, expect, it } from 'vitest';
import { mergePosTierPrices } from './pos-tier-prices';

const STORED = { PRICE_4: { sellingPriceSen: 299000, pwpPriceSen: 249000 }, PRICE_3: { sellingPriceSen: 209000 } };

describe('a bedframe\'s prices at levels other than Price 2', () => {
  it('changes only what is named, and says what each was', () => {
    expect(mergePosTierPrices(STORED, { PRICE_4: { sellingPriceSen: 309000 }, PRICE_FTL: { sellingPriceSen: 389000, pwpPriceSen: 339000 } })).toEqual({
      prices: { ...STORED, PRICE_4: { sellingPriceSen: 309000, pwpPriceSen: 249000 }, PRICE_FTL: { sellingPriceSen: 389000, pwpPriceSen: 339000 } },
      changes: [
        { field: 'pos_tier_selling:PRICE_4', oldValueSen: 299000, newValueSen: 309000 },
        { field: 'pos_tier_selling:PRICE_FTL', oldValueSen: null, newValueSen: 389000 },
        { field: 'pos_tier_pwp:PRICE_FTL', oldValueSen: null, newValueSen: 339000 },
      ],
    });
  });

  it('null and 0 clear one, and a level left with nothing goes', () => {
    expect(mergePosTierPrices(STORED, { PRICE_4: { pwpPriceSen: null }, PRICE_3: { sellingPriceSen: 0 } })).toEqual({
      prices: { PRICE_4: { sellingPriceSen: 299000 } },
      changes: [
        { field: 'pos_tier_pwp:PRICE_4', oldValueSen: 249000, newValueSen: null },
        { field: 'pos_tier_selling:PRICE_3', oldValueSen: 209000, newValueSen: null },
      ],
    });
  });

  it('the price it has already is no change, and what is stored is not touched', () => {
    const stored = structuredClone(STORED);
    expect(mergePosTierPrices(stored, { PRICE_4: { sellingPriceSen: 299000 }, PRICE_1: { sellingPriceSen: null } })).toEqual({ prices: STORED, changes: [] });
    expect(mergePosTierPrices(null, { PRICE_1: { sellingPriceSen: 1 } })!.prices).toEqual({ PRICE_1: { sellingPriceSen: 1 } });
    expect(stored).toEqual(STORED);
  });

  it.each([
    [null], [[]], ['PRICE_4'], [{ PRICE_2: { sellingPriceSen: 1 } }], [{ PRICE_5: { sellingPriceSen: 1 } }], [{ PRICE_4: null }], [{ PRICE_4: 299000 }], [{ PRICE_4: { sellPriceSen: 1 } }],
    [{ PRICE_4: { sellingPriceSen: -1 } }], [{ PRICE_4: { sellingPriceSen: 1.5 } }], [{ PRICE_4: { sellingPriceSen: '299000' } }], [{ PRICE_4: { sellingPriceSen: undefined } }],
  ])('refuses %j', (sent) => {
    expect(mergePosTierPrices(STORED, sent)).toBeNull();
  });
});
