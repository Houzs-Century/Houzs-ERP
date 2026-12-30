import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostageRow } from '../../vendor/scm/lib/postage-planning';

const h = vi.hoisted(() => ({ erp: vi.fn() }));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: h.erp }));

import { DeliveryStateTabs } from '../../vendor/scm/components/DeliveryStateTabs';
import { MobilePostagePlanning } from '../../mobile/MobilePostagePlanning';
import { PostagePlanningTab } from './PostagePlanningTab';

const row = (soNo: string, over: Partial<PostageRow>): PostageRow => ({
  so_doc_no: soNo, so_ref: null, row_type: 'so', debtor_name: 'Tan Mei Ling', phone: '0123456789', customer_state: 'Johor', postcode: '81300',
  regions: ['SOUTHERN'], delivery_message_status: null, items_left: [{ itemCode: 'PIL-1', description: 'Latex Pillow', qty: 2, valueSen: 9900 }],
  items_left_sen: 9900, accessories_left: false, ...over,
} as PostageRow);
const ROWS = [
  row('SO-1', { so_ref: 'EVT/77' }),
  row('SO-2', { debtor_name: 'Lim Ah Kow', regions: ['KL'], accessories_left: true, delivery_message_status: 'Done Postage', items_left_sen: 5000 }),
];

const onRetry = vi.fn();
function Desktop({ rows, error }: { rows: PostageRow[] | null; error: Error | null }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return <QueryClientProvider client={client}><MemoryRouter><PostagePlanningTab rows={rows} error={error} onRetry={onRetry} ticked={ticked} onTick={setTicked} canConvert={false} /></MemoryRouter></QueryClientProvider>;
}
const phone = (onOpenSo = vi.fn()) => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MobilePostagePlanning canConvert={false} onBack={() => {}} onOpenSo={onOpenSo} /></QueryClientProvider>);
  return onOpenSo;
};
const search = (value: string) => fireEvent.change(screen.getByLabelText('Search Postage Planning'), { target: { value } });

beforeEach(() => { h.erp.mockImplementation(async (path: string) => (path === '/delivery-planning/postage' ? { rows: ROWS, regions: [{ key: 'KL', label: 'KL/SEL' }, { key: 'SOUTHERN', label: 'Southern' }] } : { locks: [], maxDays: 7 })); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Postage Planning on the desktop', () => {
  it('shows what is left to post, its value and whether the customer was asked', () => {
    render(<Desktop rows={ROWS} error={null} />);
    const [first, second] = screen.getAllByTestId('postage-row');
    expect(within(first!).getByText('Not asked yet')).toBeTruthy();
    expect(first!.textContent).toContain('1 itemLatex Pillow x2');
    expect(first!.textContent).toContain('Johor 81300');
    expect(first!.textContent).toContain('99.00');
    expect(within(first!).queryByText('Accessories left')).toBeNull();
    expect(within(second!).getByText('Postage Confirm sent')).toBeTruthy();
    expect(within(second!).getByText('Accessories left')).toBeTruthy();
    expect(within(first!).getByRole('link', { name: 'SO-1' }).getAttribute('href')).toBe('/scm/sales-orders/SO-1');
  });

  it('ticks only the rows on screen and totals every ticked SO', () => {
    render(<Desktop rows={ROWS} error={null} />);
    search('lim');
    expect(screen.getAllByTestId('postage-row')).toHaveLength(1);
    fireEvent.click(screen.getByLabelText('Select all'));
    expect(screen.getByText('1 selected')).toBeTruthy();
    search('');
    fireEvent.click(screen.getByLabelText('Select SO-1'));
    expect(screen.getByText('2 selected')).toBeTruthy();
    expect(screen.getByText(/Total Amount/).textContent).toContain('149.00');
    fireEvent.click(screen.getByText('Clear'));
    expect(screen.queryByText(/selected/)).toBeNull();
  });

  it.each(['EVT/77', '0123', 'pil-1', 'tan mei'])('finds an SO by %s', (term) => {
    render(<Desktop rows={[ROWS[0]!]} error={null} />);
    search(term);
    expect(screen.getAllByTestId('postage-row')).toHaveLength(1);
  });

  it('tells a failed load apart from an empty list', () => {
    render(<Desktop rows={null} error={new Error('Server busy')} />);
    expect(screen.getByRole('alert').textContent).toContain('Server busy');
    expect(screen.queryByText('No SO has only accessories left to deliver.')).toBeNull();
    fireEvent.click(screen.getByText('Try again'));
    expect(onRetry).toHaveBeenCalledOnce();
    cleanup();
    render(<Desktop rows={[]} error={null} />);
    expect(screen.getByText('No SO has only accessories left to deliver.')).toBeTruthy();
  });
});

describe('Postage Planning on the phone', () => {
  it('lists the same SOs, by region, and opens the SO', async () => {
    const open = phone();
    expect(await screen.findAllByTestId('m-postage')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'KL/SEL' }));
    const card = screen.getByTestId('m-postage');
    expect(card.textContent).toContain('SO-2');
    expect(card.textContent).toContain('Postage Confirm sent');
    expect(card.textContent).toContain('Accessories left');
    fireEvent.click(within(card).getByRole('button'));
    expect(open).toHaveBeenCalledWith('SO-2');
  });

  it('shows why the list did not load', async () => {
    h.erp.mockRejectedValue(new Error('Server busy'));
    phone();
    expect((await screen.findByRole('alert')).textContent).toContain('Server busy');
  });
});

describe('the tab row', () => {
  it('puts Postage Planning after Delivered, with no number before it is counted', () => {
    const onChange = vi.fn();
    const tabs = (postageCount: number | null) => <DeliveryStateTabs active="ALL" counts={{ ALL: 7, DELIVERED: 3 }} postage={{ count: postageCount }} onChange={onChange} />;
    const { rerender } = render(tabs(null));
    const names = () => screen.getAllByRole('button').map((b) => b.textContent);
    expect(names()).toEqual(['All7', 'Pending Delivery0', 'Pending Schedule0', 'Overdue0', 'Delivered3', 'Postage Planning']);
    rerender(tabs(0));
    expect(names().at(-1)).toBe('Postage Planning0');
    fireEvent.click(screen.getByText('Postage Planning'));
    expect(onChange).toHaveBeenCalledWith('POSTAGE');
  });
});
