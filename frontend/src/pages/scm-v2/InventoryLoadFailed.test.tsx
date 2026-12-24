import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, test, vi } from 'vitest';

const REASON = 'Could not load the stock on hand. Please try again.';
vi.mock('../../vendor/scm/lib/authed-fetch', async (original) => ({
  ...(await original<object>()),
  authedFetch: vi.fn(async (path: string) => {
    if (path.startsWith('/inventory/products')) throw new Error(REASON);
    return { warehouses: [], products: [], categories: [], balances: [] };
  }),
}));
import { Inventory } from './Inventory';

test('a stock list that could not be read says so, and shows no zero stock', async () => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><Inventory /></MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByText(REASON, { exact: false })).toBeTruthy();
  expect(screen.getAllByText('Stock could not be loaded.').length).toBeGreaterThan(0);
  expect(screen.queryByText('No SKUs match the filters.')).toBeNull();
  expect(screen.queryByText(/^0 SKU rows/)).toBeNull();
});
