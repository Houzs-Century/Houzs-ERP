import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock('../../vendor/scm/lib/authed-fetch', async (orig) => ({ ...(await orig<object>()), authedFetch }));
vi.mock('../../auth/AuthContext', async (orig) => ({
  ...(await orig<object>()),
  useAuth: () => ({ can: () => true, user: { id: 7, permissions: ['*'] }, pageAccess: () => 'full' }),
}));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => vi.fn() }));

import { GrnNew } from './GrnNew';

const FAILED = "Couldn't load the purchase orders. Load them before you receive by hand.";
const ORDER = {
  id: 'po-1', po_number: 'ZZPO-1', status: 'SUBMITTED', po_date: '2026-12-01', currency: 'MYR',
  supplier_id: 'sup-1', supplier: { id: 'sup-1', code: 'ZZ-1', name: 'ZZTEST Supplier' },
};
const refused = () => Promise.reject(Object.assign(new Error('ZZTEST could not load'), { status: 403 }));

let orders: () => Promise<unknown>;
let asked = 0;

beforeEach(() => {
  asked = 0;
  orders = () => Promise.resolve({ purchaseOrders: [ORDER] });
  authedFetch.mockReset();
  authedFetch.mockImplementation((path: string) => {
    if (path === '/mfg-purchase-orders') {
      asked += 1;
      return orders();
    }
    if (path.startsWith('/mfg-purchase-orders/')) return Promise.resolve({ purchaseOrder: ORDER, items: [] });
    return Promise.resolve({});
  });
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const show = (url = '/scm/grns/new') => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[url]}><GrnNew /></MemoryRouter>
  </QueryClientProvider>,
);
const box = () => screen.getByRole<HTMLInputElement>('combobox', { name: 'Receive against PO' });

describe('New Goods Receipt when the purchase orders did not load', () => {
  it('says so with Try again, and does not read as a manual receipt', async () => {
    orders = refused;
    show();
    expect((await screen.findByRole('alert')).textContent).toContain(FAILED);
    expect(box().value).toBe('');
    expect(box().placeholder).toBe('Purchase orders not loaded');
    expect(box().disabled).toBe(true);
  });

  it('Try again reads the orders, and one can be picked', async () => {
    orders = refused;
    show();
    const again = await screen.findByRole('button', { name: 'Try again' });
    orders = () => Promise.resolve({ purchaseOrders: [ORDER] });
    fireEvent.click(again);
    await waitFor(() => expect(box().value).toBe('— Manual receipt (no PO) —'));
    expect(asked).toBe(2);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.focus(box());
    fireEvent.mouseDown(await screen.findByRole('option', { name: /ZZPO-1/ }));
    await waitFor(() => expect(box().value).toContain('ZZPO-1'));
  });

  it('says it is loading until the orders come', async () => {
    orders = () => new Promise(() => {});
    show();
    await waitFor(() => expect(asked).toBe(1));
    expect(box().value).toBe('');
    expect(box().placeholder).toBe('Loading POs…');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says the orders did not load when there is no connection', async () => {
    onlineManager.setOnline(false);
    show();
    expect((await screen.findByRole('alert')).textContent).toContain(FAILED);
    expect(asked).toBe(0);
  });

  it('still opens as a manual receipt when no order is waiting', async () => {
    orders = () => Promise.resolve({ purchaseOrders: [{ ...ORDER, status: 'RECEIVED' }] });
    show();
    await waitFor(() => expect(box().value).toBe('— Manual receipt (no PO) —'));
    expect(box().disabled).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
