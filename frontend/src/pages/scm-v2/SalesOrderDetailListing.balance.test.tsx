import { cleanup, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';

const authedFetch = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => authedFetch(...a) }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
type Col = { key: string; accessor: (r: unknown) => React.ReactNode; exportValue: (r: unknown) => string | number };
vi.mock('../../components/DataGridCompat', () => ({
  DataGridCompat: ({ rows, columns }: { rows: { id: string }[]; columns: Col[] }) => (
    <>
      {rows.map((r) => (
        <div key={r.id} data-testid={r.id}>
          {columns.filter((c) => c.key === 'balance' || c.key === 'payment').map((c) => <span key={c.key} data-testid={c.key}>{c.accessor(r)}</span>)}
          <span data-testid="exported">{JSON.stringify(columns.find((c) => c.key === 'balance')?.exportValue(r))}</span>
        </div>
      ))}
    </>
  ),
}));

import { SalesOrderDetailListing } from './SalesOrderDetailListing';

const row = (id: string, balanceSen: number | null, status: string, paidSen: number) => ({
  id, doc_no: `SO-${id.charAt(0)}`, currency: 'MYR', balance_sen: balanceSen, status,
  local_total_sen: 1000, paid_total_sen: paidSen, total_sen: 500,
});
const cells = async (id: string) => {
  const line = within(await screen.findByTestId(id));
  return ['balance', 'payment', 'exported'].map((k) => line.getByTestId(k).textContent);
};

afterEach(cleanup);

test('the balance prints and exports on the first line only, the payment state on every line', async () => {
  authedFetch.mockResolvedValue({ rows: [row('A1', 750, 'CONFIRMED', 250), row('A2', null, 'CONFIRMED', 250), row('B1', 0, 'DELIVERED', 1000), row('C1', 1000, 'CONFIRMED', 0), row('D1', 1000, 'CANCELLED', 0)] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><SalesOrderDetailListing /></MemoryRouter>
    </QueryClientProvider>,
  );
  const [firstBalance, firstState, firstExport] = await cells('A1');
  expect(firstBalance).toContain('7.50');
  expect([firstState, firstExport]).toEqual(['Partly paid', '7.5']);
  expect(await cells('A2')).toEqual(['—', 'Partly paid', '""']);
  expect((await cells('B1')).slice(1)).toEqual(['Paid', '0']);
  expect((await cells('C1'))[1]).toBe('Unpaid');
  expect((await cells('D1'))[1]).toBe('—');
});
