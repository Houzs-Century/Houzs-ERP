import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';

const authedFetch = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => authedFetch(...a) }));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => () => Promise.resolve() }));
vi.mock('../../auth/capabilities', () => ({ useCapability: () => true }));
vi.mock('../../vendor/scm/components/SupplyCategoryPicker', () => ({ useSupplierCategoryPool: () => ['Sofa'], SupplyCategoryPicker: () => null }));
vi.mock('../../components/DataGridCompat', () => ({
  DataGridCompat: (p: { rows: unknown[]; isLoading: boolean; emptyMessage: ReactNode }) => (
    <div data-testid="grid">{p.isLoading ? 'loading' : p.rows.length === 0 ? p.emptyMessage : 'rows'}</div>
  ),
}));

import { Suppliers } from './Suppliers';

let here = '';
function Where() {
  here = useLocation().search;
  return null;
}
const renderAt = (query: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[`/scm/suppliers${query}`]}><Suppliers /><Where /></MemoryRouter>
  </QueryClientProvider>,
);
const grid = () => screen.getByTestId('grid').textContent;
const NONE = 'No suppliers yet.';

beforeEach(() => {
  authedFetch.mockReset();
  authedFetch.mockResolvedValue({ suppliers: [], total: 0, page: 0, pageSize: 50 });
});
afterEach(cleanup);

test('a search with no match says so, and Clear search empties the box and the address', async () => {
  renderAt('?q=zz+sofa');
  await waitFor(() => expect(grid()).toContain('No suppliers match your search.'));
  expect(grid()).not.toContain(NONE);
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
  expect((screen.getByPlaceholderText(/^Search by code/) as HTMLInputElement).value).toBe('');
  await waitFor(() => expect(grid()).toBe(NONE));
  expect(here).toBe('');
});

test('a filter with no match says so, and Clear filters takes it off the address', async () => {
  renderAt('?status=BLOCKED');
  await waitFor(() => expect(grid()).toContain('No suppliers match these filters.'));
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  await waitFor(() => expect(grid()).toBe(NONE));
  expect(here).toBe('');
});

test('a list that did not load says neither, even with a search typed', async () => {
  authedFetch.mockRejectedValue(new Error('down'));
  renderAt('?q=zz');
  await waitFor(() => expect(grid()).toContain("Couldn't load the suppliers."));
  expect(grid()).not.toContain('match your search');
  expect(grid()).not.toContain(NONE);
});
