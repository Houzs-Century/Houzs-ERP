// The 2990 POS colour picker shows the swatch card's name - the fabric's whole
// Description - instead of "code + colour" (owner 2026-12-03). The values below
// are company 2's production rows after the 2026-10-31 rename to the cards.
import { describe, expect, it } from 'vitest';

import { cardNameByCode } from './fabric-colours';

describe('cardNameByCode', () => {
  it('keeps the card prefix that label drops', () => {
    const m = cardNameByCode([
      { fabric_code: 'BROWNIE-01', fabric_description: 'HOME-01 Cream', is_active: true },
      { fabric_code: 'KN06', fabric_description: 'EM-01 Pearl', is_active: true },
    ]);
    expect(m.get('BROWNIE-01')).toBe('HOME-01 Cream');
    expect(m.get('KN06')).toBe('EM-01 Pearl');
  });

  it('gives no card name for a blank Description or one that is only the code', () => {
    const m = cardNameByCode([
      { fabric_code: 'BROWNIE-11', fabric_description: 'BROWNIE-11', is_active: true },
      { fabric_code: 'X1', fabric_description: '  ', is_active: true },
      { fabric_code: 'X2', fabric_description: null, is_active: true },
    ]);
    expect(m.size).toBe(0);
  });

  it('takes the active row over a retired twin of the same code, in either order', () => {
    const live = { fabric_code: 'HR805-90', fabric_description: 'HR-90 Live', is_active: true };
    const dead = { fabric_code: 'HR805-90 ', fabric_description: 'Old name', is_active: false };
    expect(cardNameByCode([live, dead]).get('HR805-90')).toBe('HR-90 Live');
    expect(cardNameByCode([dead, live]).get('HR805-90')).toBe('HR-90 Live');
  });
});
