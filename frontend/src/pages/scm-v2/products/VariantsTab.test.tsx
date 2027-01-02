import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveFailedError } from '../../../vendor/scm/lib/save-blocker';
import { VariantsTab } from './VariantsTab';

const { savePrice, refetch, skus } = vi.hoisted(() => ({
  savePrice: vi.fn(),
  refetch: vi.fn(),
  skus: [{ id: 'sku-1', code: 'TEST-1A', name: 'Test sofa', category: 'SOFA', model_id: 'm1', base_price_sen: 1000, price1_sen: 2000, status: 'ACTIVE' }],
}));

vi.mock('@tanstack/react-query', async (actual) => ({
  ...(await actual<object>()),
  useQuery: () => ({ data: [{ id: 'm1', model_code: 'M1', name: 'Model', category: 'SOFA' }], isLoading: false, error: null }),
}));
vi.mock('../../../vendor/scm/lib/product-categories-store', () => ({ useProductCategories: () => ({ active: [] }) }));
vi.mock('../../../vendor/scm/lib/mfg-products-queries', async (actual) => ({
  ...(await actual<object>()),
  useMfgProducts: () => ({ data: skus, isLoading: false, error: null, refetch }),
  useUpdateMfgProductStatus: () => ({ mutateAsync: vi.fn() }),
  useUpdateMfgProductPrices: () => ({ mutateAsync: savePrice }),
}));

const open = () => render(<MemoryRouter initialEntries={['/?cat=SOFA&model=m1']}><VariantsTab /></MemoryRouter>);
const cell = () => screen.getByLabelText('Price override for TEST-1A');
const type = (value: string) => { fireEvent.change(cell(), { target: { value } }); fireEvent.blur(cell()); };
const save = () => fireEvent.click(screen.getByRole('button', { name: /save/i }));

describe('Variants price override', () => {
  beforeEach(() => { savePrice.mockReset(); refetch.mockReset(); });

  it('a price changed by somebody else is refused first, and a second Save replaces the price there now', async () => {
    savePrice.mockRejectedValueOnce(new SaveFailedError('Price 1 is now RM 25.00.', [], null, [{ field: 'price1Sen', current: 2500 }])).mockResolvedValueOnce({ ok: true });
    open();
    type('30');
    save();
    await screen.findByText(/TEST-1A: Price 1 is now RM 25.00/);
    expect(savePrice).toHaveBeenLastCalledWith({ id: 'sku-1', price1Sen: 3000, was: { price1Sen: 2000 } });
    save();
    await waitFor(() => expect(savePrice).toHaveBeenCalledTimes(2));
    expect(savePrice).toHaveBeenLastCalledWith({ id: 'sku-1', price1Sen: 3000, was: { price1Sen: 2500 } });
  });

  it('leaving a cell unchanged saves nothing, and a price typed back after clearing is not saved as blank', async () => {
    savePrice.mockResolvedValue({ ok: true });
    open();
    fireEvent.blur(cell());
    expect(screen.queryByRole('button', { name: /^save/i })?.hasAttribute('disabled') ?? true).toBe(true);
    type('');
    type('20');
    save();
    await waitFor(() => expect(savePrice).toHaveBeenCalledWith({ id: 'sku-1', price1Sen: 2000, was: { price1Sen: 2000 } }));
  });
});
