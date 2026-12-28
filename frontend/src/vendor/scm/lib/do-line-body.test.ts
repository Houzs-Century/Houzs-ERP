import { describe, expect, it } from 'vitest';
import { lockedDoLineBody } from './do-line-body';

const LINE = { itemCode: 'PILLOW', itemGroup: 'accessory', variants: { fabricCode: 'PC151-01' }, qty: 2, unitPriceSen: 100 };
const OPENED = JSON.stringify(LINE);

describe('lockedDoLineBody', () => {
  it('leaves out the product and spec as opened, so a price edit is only a price edit', () => {
    expect(lockedDoLineBody({ ...LINE, unitPriceSen: 90 }, OPENED)).toEqual({ qty: 2, unitPriceSen: 90 });
  });

  it('sends a colour picked before the lock came, so the server can refuse it', () => {
    expect(lockedDoLineBody({ ...LINE, variants: { fabricCode: 'PC151-02' } }, OPENED))
      .toEqual({ variants: { fabricCode: 'PC151-02' }, qty: 2, unitPriceSen: 100 });
  });
});
