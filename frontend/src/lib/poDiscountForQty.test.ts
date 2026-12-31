import { describe, expect, test } from 'vitest';
import { poDiscountForQty } from './poDiscountForQty';

describe('poDiscountForQty', () => {
  test('receiving the whole line takes the whole discount', () => {
    expect(poDiscountForQty({ qty: 1, discountSen: 8800 }, 1)).toBe(8800);
    expect(poDiscountForQty({ qty: 2, discountSen: 19400 }, 2)).toBe(19400);
  });

  test('receiving part of the line takes that part of the discount', () => {
    expect(poDiscountForQty({ qty: 2, discountSen: 19400 }, 1)).toBe(9700);
    expect(poDiscountForQty({ qty: 3, discountSen: 1000 }, 1)).toBe(333);
  });

  test('a line with no discount or no quantity takes none', () => {
    expect(poDiscountForQty({ qty: 4, discountSen: 0 }, 2)).toBe(0);
    expect(poDiscountForQty({ qty: 0, discountSen: 500 }, 1)).toBe(0);
  });
});
