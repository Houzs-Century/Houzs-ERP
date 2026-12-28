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
      .toMatchObject({ variants: { fabricCode: 'PC151-02' } });
    expect(lockedDoLineBody({ ...LINE, itemCode: 'CUSHION' }, OPENED)).toMatchObject({ itemCode: 'CUSHION' });
  });

  it('leaves out the group and the total height the card fills in by itself: nobody edited them', () => {
    const bed = { itemCode: 'BED-1', itemGroup: 'others', variants: { gap: '10', divanHeight: '8' }, qty: 1 };
    expect(lockedDoLineBody({ ...bed, itemGroup: 'bedframe', variants: { ...bed.variants, totalHeight: '18' } }, JSON.stringify(bed))).toEqual({ qty: 1 });
  });
});
