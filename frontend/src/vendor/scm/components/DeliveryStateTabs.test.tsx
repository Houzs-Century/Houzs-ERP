import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DeliveryStateTabs } from './DeliveryStateTabs';

afterEach(cleanup);
const tabs = (postage: { count: number | null } | null) => {
  render(<DeliveryStateTabs active="ALL" counts={{ ALL: 3 }} postage={postage} onChange={() => {}} />);
  return screen.getAllByRole('button').map((b) => b.textContent);
};

describe('the tabs of Delivery Planning', () => {
  it('end with Postage Planning', () => { expect(tabs({ count: 4 }).at(-1)).toBe('Postage Planning4'); });
  it('have no Postage Planning while it is turned off', () => {
    const shown = tabs(null);
    expect(shown[0]).toBe('All3');
    expect(shown.join()).not.toContain('Postage');
  });
});
