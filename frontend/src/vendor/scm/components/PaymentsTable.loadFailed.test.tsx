import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const { read } = vi.hoisted(() => ({ read: { current: { data: undefined as unknown, isLoading: false, isError: false, refetch: vi.fn() } } }));

vi.mock('../lib/sales-order-queries', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useSalesOrderPayments: (docNo: string | null) => (docNo ? read.current : { data: undefined, isLoading: false, isError: false, refetch: vi.fn() }),
  useAddSalesOrderPayment: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useEditSalesOrderPayment: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useAttachSalesOrderPaymentSlip: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteSalesOrderPayment: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => ({ can: () => false, user: { permissions: [] } }) }));
vi.mock('../lib/auth', () => ({ useAuth: () => ({ staff: null }) }));
vi.mock('../lib/admin-queries', () => ({ useStaff: () => ({ data: [] }), usePickableStaff: () => ({ data: [] }) }));
vi.mock('../lib/so-dropdown-options-queries', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useSoDropdownOptions: () => ({ data: undefined }),
}));
vi.mock('../lib/so-money-queries', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useConvertSources: () => ({ data: { sources: [] } }),
}));
vi.mock('./OrderMoneyPanel', () => ({ OrderMoneyPanel: () => null }));
vi.mock('./RefundsLine', () => ({ RefundsLine: () => null }));
vi.mock('./BackdateRequestsPanel', () => ({ BackdateRequestsPanel: () => null }));
vi.mock('./NotifyDialog', () => ({ useNotify: () => vi.fn() }));
vi.mock('./ConfirmDialog', () => ({ useConfirm: () => vi.fn(), usePrompt: () => vi.fn() }));
vi.mock('../../../lib/unsavedWork', () => ({ useUnsavedWork: () => undefined }));

import { PaymentsTable, type PaymentDraft } from './PaymentsTable';

const wrap = (ui: ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>
);
const order = () => <PaymentsTable docNo="2990-SO-2609-164" grandTotalSen={500_000} locked />;
const invoice = () => <PaymentsTable docNo={null} payments={[]} onChange={vi.fn()} grandTotalSen={500_000} locked savedPaymentsRead={read.current} />;
const NOTHING = /No payments recorded yet/;

afterEach(cleanup);

describe.each([['a saved sales order', order], ['a sales invoice', invoice]])('the payments of %s', (_name, table) => {
  it('that did not load: says so, shows no count, no paid figure and no balance, and Try again reads them again', () => {
    const refetch = vi.fn();
    read.current = { data: undefined, isLoading: false, isError: true, refetch };
    const { container } = render(wrap(table()));
    expect(screen.getByRole('alert').textContent).toContain("Couldn't load the payments. Some may already be recorded.");
    expect(screen.queryByText(NOTHING)).toBeNull();
    expect(screen.getByText('— transactions')).toBeTruthy();
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(container.textContent).not.toContain('5,000');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('still on their way: Loading, not "no payments"', () => {
    read.current = { data: undefined, isLoading: true, isError: false, refetch: vi.fn() };
    render(wrap(table()));
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryByText(NOTHING)).toBeNull();
  });

  it('loaded and none recorded: says so, with the whole balance owing', () => {
    read.current = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
    const { container } = render(wrap(table()));
    expect(screen.getByText(NOTHING)).toBeTruthy();
    expect(screen.getByText('0 transactions')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(container.textContent).toContain('5,000');
  });
});

describe('Add Payment on a saved sales order', () => {
  const HINT = /The amount is blank because the earlier payments did not load/;
  const editable = () => render(wrap(<PaymentsTable docNo="2990-SO-2609-164" grandTotalSen={500_000} />));
  const add = () => fireEvent.click(screen.getByRole('button', { name: 'Add Payment' }));
  const amount = () => screen.getByTitle<HTMLInputElement>(/^Click to edit/);

  it('leaves the amount blank and says why when the earlier payments did not load', () => {
    read.current = { data: undefined, isLoading: false, isError: true, refetch: vi.fn() };
    editable();
    expect(screen.queryByText(HINT)).toBeNull();
    add();
    expect(amount().value).toBe('');
    expect(screen.getByText(HINT)).toBeTruthy();
    fireEvent.change(amount(), { target: { value: '1200' } });
    fireEvent.blur(amount());
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('leaves the amount blank while they are still loading', () => {
    read.current = { data: undefined, isLoading: true, isError: false, refetch: vi.fn() };
    editable();
    add();
    expect(amount().value).toBe('');
  });

  it('still fills in what is left to pay when they loaded', () => {
    read.current = { data: [{ id: 'p1', amount_sen: 200_000, paid_at: '2026-12-01', method: 'cash' }], isLoading: false, isError: false, refetch: vi.fn() };
    editable();
    add();
    expect(amount().value).toBe('3,000.00');
    expect(screen.queryByText(HINT)).toBeNull();
  });
});

it('Add Payment on a sales invoice hands over a blank amount when the earlier payments did not load', () => {
  read.current = { data: undefined, isLoading: false, isError: true, refetch: vi.fn() };
  const onChange = vi.fn<(next: PaymentDraft[]) => void>();
  render(wrap(<PaymentsTable docNo={null} payments={[]} onChange={onChange} grandTotalSen={500_000} savedPaymentsRead={read.current} />));
  fireEvent.click(screen.getByRole('button', { name: 'Add Payment' }));
  expect(onChange.mock.calls[0]?.[0].map((d) => d.amountSen)).toEqual([0]);
});
