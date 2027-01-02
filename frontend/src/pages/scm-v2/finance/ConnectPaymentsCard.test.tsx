import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: vi.fn() }));
vi.mock('../../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => vi.fn() }));

import { authedFetch } from '../../../vendor/scm/lib/authed-fetch';
import { ConnectPaymentsCard } from './ConnectPaymentsCard';
import type { ConnectPayment } from './finance-todo-queries';

const fetched = vi.mocked(authedFetch);
const pay = (n: number, over: Partial<ConnectPayment> = {}): ConnectPayment => ({
  id: `p${n}`, orderRef: `SO-${n}`, orderNo: null, customer: 'Test Customer', amountSen: 10_000 * n, paidOn: '2026-12-20', bankRef: `REF${n}`,
  hasSlip: true, why: 'No sales order in this company has the number the customer gave.', next: 'Find the right order.', since: '2026-12-21', ...over,
});
const show = (rows: ConnectPayment[], elsewhere: Array<{ company: string; count: number }> = []) => render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter><ConnectPaymentsCard payments={{ rows, elsewhere }} today="2026-12-26" /></MemoryRouter>
  </QueryClientProvider>,
);

beforeEach(() => { fetched.mockReset().mockResolvedValue({ ok: true }); });

describe('customer payments from Houzs Connect', () => {
  test('each has its order number, amount, date, bank reference and reason; Open order only when an order was found', () => {
    show([pay(1), pay(2, { orderNo: 'SO-2' })]);
    for (const t of ['SO-1', 'RM 100.00', 'REF1']) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.getAllByText('Paid 20 Dec 2026')).toHaveLength(2);
    const links = screen.getAllByRole('link', { name: 'Open order' });
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/scm/sales-orders/SO-2']);
  });

  test('Already entered saves that one payment', async () => {
    show([pay(1)]);
    fireEvent.click(screen.getByRole('button', { name: 'Already entered' }));
    await waitFor(() => expect(fetched).toHaveBeenCalledWith('/accounting/todo/connect-payments/p1/entered', { method: 'POST' }));
  });

  test('shows the oldest five, then all; and what waits in another company', () => {
    show([1, 2, 3, 4, 5, 6, 7].map((n) => pay(n)), [{ company: '2990s', count: 3 }]);
    expect(screen.queryByText('SO-6')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all 7' }));
    expect(screen.getByText('SO-7')).toBeTruthy();
    expect(screen.getByText('3 more in 2990s. Change company to see them.')).toBeTruthy();
  });

  test('takes no room when nothing waits', () => {
    expect(show([]).container.textContent).toBe('');
  });
});
