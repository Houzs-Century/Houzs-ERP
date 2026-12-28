import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';

const { orders } = vi.hoisted(() => ({ orders: vi.fn() }));
vi.mock('../../vendor/scm/lib/authed-fetch', async (orig) => ({ ...(await orig<object>()), authedFetch: vi.fn(async () => ({})) }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ can: () => true, user: { permissions: [] }, pageAccess: () => 'full' }) }));
vi.mock('../../vendor/scm/lib/purchase-consignment-order-queries', async (orig) => ({
  ...(await orig<object>()),
  usePurchaseConsignmentOrders: orders,
  usePurchaseConsignmentOrderDetail: () => ({ data: undefined }),
}));

import { PurchaseConsignmentReceiveNew } from './PurchaseConsignmentReceiveNew';

const show = (read: object) => {
  orders.mockReturnValue(read);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><PurchaseConsignmentReceiveNew /></MemoryRouter>
    </QueryClientProvider>,
  );
};
afterEach(cleanup);

test('orders that did not load: it says so with a retry, and does not send the person to receive by hand', () => {
  const refetch = vi.fn();
  show({ data: undefined, isLoading: false, isError: true, refetch });
  expect(screen.getByRole('option', { name: "Couldn't load orders" })).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain("Couldn't load the orders. Load them before you receive by hand.");
  expect(screen.queryByText(/No outstanding orders/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(refetch).toHaveBeenCalledTimes(1);
});

test('no order waiting: it still says to receive by hand', () => {
  show({ data: [], isLoading: false, isError: false, refetch: vi.fn() });
  expect(screen.getByRole('option', { name: /No outstanding orders — receive manually below/ })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});
