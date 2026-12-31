/* HC-0197: a 64-customer blast in one request ran past the 30 s deadline. The
   modal now sends SEND_CHUNK customers per request, a failed request fails only
   its own customers, and only the rows that went out are handed back. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, test, vi } from 'vitest';
import type { PlanningOrder } from '../lib/delivery-planning-queries';

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock('../lib/authed-fetch', () => ({ authedFetch }));
vi.mock('../lib/dialog-service', () => ({ serviceNotify: vi.fn() }));
const { SendDeliveryMessageModal, SEND_CHUNK } = await import('./SendDeliveryMessageModal');
const { NotifyProvider } = await import('./NotifyDialog');

const row = (i: number): PlanningOrder => ({
  row_type: 'so', so_doc_no: `HC-SO-${String(i).padStart(6, '0')}`, phone: `+60 12-${String(1000000 + i)}`,
  debtor_name: `Customer ${i}`, branding: 'AKEMI', customer_delivery_date: '2026-11-10', amended_delivery_date: null,
  balance_sen: 0, balance_sen_live: 0, regions: ['KL'],
} as unknown as PlanningOrder);

describe('SendDeliveryMessageModal sends in chunks', () => {
  test('23 customers go in 3 requests; the timed-out one fails only its own customers', async () => {
    const rows = Array.from({ length: 23 }, (_, i) => row(i + 1));
    const bodies: string[][] = [];
    authedFetch.mockImplementation((path: string, init?: { body?: string }) => {
      if (path !== '/delivery-messages/send') return Promise.resolve({ orders: [], counts: {}, regions: [] });
      const docNos = (JSON.parse(init?.body ?? '{}') as { docNos: string[] }).docNos;
      bodies.push(docNos);
      if (bodies.length === 2) return Promise.reject(new Error('That took too long.'));
      return Promise.resolve({ sent: docNos.map((d) => ({ phone: d, docNos: [d], httpCode: 200 })), failed: [], skipped: [], statusNotMoved: [] });
    });
    const onSent = vi.fn();
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NotifyProvider>
          <SendDeliveryMessageModal postageOn rows={rows} kind="delivery" onClose={vi.fn()} onSent={onSent} />
        </NotifyProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send 23 messages' }));
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));

    expect(bodies.map((b) => b.length)).toEqual([SEND_CHUNK, SEND_CHUNK, 3]);
    const sent = (onSent.mock.calls[0]![0] as PlanningOrder[]).map((o) => o.so_doc_no);
    expect(sent).toEqual([...bodies[0]!, ...bodies[2]!]);
    expect(await screen.findByText(/Failed 10: .*\(That took too long\.\)/)).toBeTruthy();
  });

  test('an SO short of stock is not sent, and the user reads which item and how many', async () => {
    cleanup();
    authedFetch.mockImplementation((path: string) => Promise.resolve(path === '/delivery-messages/send'
      ? { sent: [], failed: [], skipped: [{ docNo: 'HC-SO-000001', reason: 'postage_short', detail: 'short of Pillow x2' }], statusNotMoved: [] }
      : { orders: [], counts: {}, regions: [] }));
    render(
      <QueryClientProvider client={new QueryClient()}><NotifyProvider><SendDeliveryMessageModal postageOn rows={[row(1)]} kind="postage" onClose={vi.fn()} /></NotifyProvider></QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send 1 message' }));
    expect(await screen.findByText('Nothing sent')).toBeTruthy();
    expect(screen.getByText('Skipped 1: HC-SO-000001 (short of Pillow x2).')).toBeTruthy();
    cleanup();
  });

  test('Postage Confirm goes to an SO whose accessories have no lorry date only while postage by SPX is on; a dated message never does', () => {
    const left = { ...row(1), split_part: 'balance', customer_delivery_date: null, effective_delivery_date: null } as PlanningOrder;
    const show = (kind: 'postage' | 'delivery', postageOn: boolean) => render(
      <QueryClientProvider client={new QueryClient()}><NotifyProvider><SendDeliveryMessageModal postageOn={postageOn} rows={[left]} kind={kind} onClose={vi.fn()} /></NotifyProvider></QueryClientProvider>,
    );
    show('postage', true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send 1 message' }).disabled).toBe(false);
    cleanup();
    show('delivery', true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send 0 messages' }).disabled).toBe(true);
    cleanup();
    show('postage', false);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send 0 messages' }).disabled).toBe(true);
  });
});
