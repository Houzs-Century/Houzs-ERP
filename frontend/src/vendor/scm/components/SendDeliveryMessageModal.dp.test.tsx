import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { PlanningOrder } from '../lib/delivery-planning-queries';

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock('../lib/authed-fetch', () => ({ authedFetch }));
vi.mock('../lib/dialog-service', () => ({ serviceNotify: vi.fn() }));
const { SendDeliveryMessageModal } = await import('./SendDeliveryMessageModal');
const { NotifyProvider } = await import('./NotifyDialog');

const PHONE = '+60123456789';
const KEY = 'DP:11111111-1111-4111-8111-111111111111';
const dp = (over: Record<string, unknown> = {}) => ({
  row_type: 'dp', dp_job_type: 'DELIVERY', so_doc_no: KEY, dp_no: 'DP-261201-AAA01', phone: PHONE, debtor_name: 'Test Customer',
  branding: null, customer_delivery_date: '2026-12-30', amended_delivery_date: null, balance_sen: 0, balance_sen_live: 0, regions: ['KL'], ...over,
}) as unknown as PlanningOrder;
const so = {
  row_type: 'so', so_doc_no: 'HC-SO-001', phone: PHONE, debtor_name: 'Test Customer', branding: 'AKEMI',
  customer_delivery_date: '2026-12-30', amended_delivery_date: null, balance_sen: 0, balance_sen_live: 0, regions: ['KL'],
} as unknown as PlanningOrder;

const bodies: Record<string, { docNos: string[] }[]> = {};
function mount(rows: PlanningOrder[], reply?: Record<string, unknown>) {
  authedFetch.mockImplementation((path: string, init?: { body?: string }) => {
    const body = JSON.parse(init?.body ?? '{}') as { docNos: string[] };
    (bodies[path] ??= []).push(body);
    if (path === '/delivery-messages/cosiblings') return Promise.resolve({ siblings: [] });
    return Promise.resolve(reply ?? { sent: [{ phone: PHONE, docNos: body.docNos, httpCode: 200 }], failed: [], skipped: [], statusNotMoved: [] });
  });
  const onSent = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
      <NotifyProvider><SendDeliveryMessageModal postageOn rows={rows} kind="delivery" onClose={vi.fn()} onSent={onSent} /></NotifyProvider>
    </QueryClientProvider>,
  );
  return onSent;
}

describe('SendDeliveryMessageModal with a DP delivery', () => {
  beforeEach(() => { for (const k of Object.keys(bodies)) delete bodies[k]; });

  test('shows the DP number and sends the row', async () => {
    const onSent = mount([dp()]);
    expect(screen.getByText('DP-261201-AAA01')).toBeTruthy();
    expect(screen.queryByText(/DP:1111/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Send 1 message/ }));
    await waitFor(() => expect(onSent).toHaveBeenCalled());
    expect(bodies['/delivery-messages/send']![0]!.docNos).toEqual([KEY]);
    expect(bodies['/delivery-messages/cosiblings']).toBeUndefined();
  });

  test('the same customer\'s Sales Order and DP delivery are one message', async () => {
    const onSent = mount([so, dp()]);
    fireEvent.click(screen.getByRole('button', { name: /^Send 1 message/ }));
    await waitFor(() => expect(onSent).toHaveBeenCalled());
    expect(bodies['/delivery-messages/send']![0]!.docNos).toEqual(['HC-SO-001', KEY]);
    expect(bodies['/delivery-messages/cosiblings']![0]!.docNos).toEqual(['HC-SO-001']);
  });

  test('a DP order with no DP number is not sent and says what to do', () => {
    mount([dp({ dp_no: null })]);
    expect(screen.getByText(/no DP number yet: DP order for Test Customer. Assign a lorry first/)).toBeTruthy();
    expect((screen.getByRole('button', { name: /^Send 0 messages/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('a skipped DP row is named by its DP number', async () => {
    mount([dp()], { sent: [], failed: [], skipped: [{ docNo: KEY, reason: 'dp_cancelled' }], statusNotMoved: [] });
    fireEvent.click(screen.getByRole('button', { name: /^Send 1 message/ }));
    expect(await screen.findByText(/DP-261201-AAA01 \(DP order is cancelled\)/)).toBeTruthy();
  });
});
