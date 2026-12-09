import { describe, expect, it } from 'vitest';
import { TOOLBAR_BTN_ALERT } from './Mrp';

describe('MRP Transfer button alert style', () => {
  it('is red while there are transfer suggestions', () => {
    expect(TOOLBAR_BTN_ALERT).toContain('text-red-700');
    expect(TOOLBAR_BTN_ALERT).toContain('border-red-300');
  });
});
