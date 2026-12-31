/* Co-delivery safeguard in the Send Now preview (owner 2026-12-03): the plain
   delivery follow-up lists the customer's OTHER same-day orders that were not
   ticked, default-included, and the operator may untick one to leave it out —
   the Chew sofa / bedframe sighting. Same harness as the chunks test. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, test, vi } from 'vitest';
import type { PlanningOrder } from '../lib/delivery-planning-queries';

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock('../lib/authed-fetch', () => ({ authedFetch }));
vi.mock('../lib/dialog-service', () => ({ serviceNotify: vi.fn() }));
const { SendDeliveryMessageModal } = await import('./SendDeliveryMessageModal');
const { NotifyProvider } = await import('./NotifyDialog');

const PHONE = '+60123456789';
const bed = {
  row_type: 'so', so_doc_no: 'HC-SO-BED', phone: PHONE, debtor_name: 'Chew', branding: 'BEDFRAME',
  customer_delivery_date: '2026-12-07', amended_delivery_date: '2026-12-08',
  balance_sen: 0, balance_sen_live: 0, regions: ['KL'],
} as unknown as PlanningOrder;

const sofaSibling = {
  so_doc_no: 'HC-SO-SOFA', phone: PHONE, debtor_name: 'Chew', branding: 'ZANOTTI', ref: 'HC 013288',
  company_id: 1, effective_date: '2026-12-08', delivery_message_status: 'To Send Delivery Date',
};

function mountSend(onSendBody: (body: { docNos: string[]; excludeDocNos?: string[] }) => void) {
  authedFetch.mockImplementation((path: string, init?: { body?: string }) => {
    if (path === '/delivery-messages/cosiblings') return Promise.resolve({ siblings: [sofaSibling] });
    if (path === '/delivery-messages/send') {
      const body = JSON.parse(init?.body ?? '{}') as { docNos: string[]; excludeDocNos?: string[] };
      onSendBody(body);
      return Promise.resolve({ sent: body.docNos.map((d) => ({ phone: PHONE, docNos: [d], httpCode: 200 })), failed: [], skipped: [], statusNotMoved: [] });
    }
    return Promise.resolve({});
  });
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <NotifyProvider>
        <SendDeliveryMessageModal postageOn rows={[bed]} kind="delivery" onClose={vi.fn()} onSent={vi.fn()} />
      </NotifyProvider>
    </QueryClientProvider>,
  );
}

describe('SendDeliveryMessageModal co-delivery preview', () => {
  test('lists the un-ticked same-day sibling and sends it by default', async () => {
    let sent: { docNos: string[]; excludeDocNos?: string[] } | null = null;
    mountSend((b) => { sent = b; });

    expect(await screen.findByText(/HC-SO-SOFA · ZANOTTI/)).toBeTruthy();
    const box = screen.getByRole('checkbox') as HTMLInputElement;
    expect(box.checked).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /^Send 1 message/ }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent!.docNos.sort()).toEqual(['HC-SO-BED', 'HC-SO-SOFA']);
    expect(sent!.excludeDocNos ?? []).toEqual([]);
  });

  test('unticking the sibling drops it and sends it as an opt-out (excludeDocNos)', async () => {
    let sent: { docNos: string[]; excludeDocNos?: string[] } | null = null;
    mountSend((b) => { sent = b; });

    await screen.findByText(/HC-SO-SOFA · ZANOTTI/);
    fireEvent.click(screen.getByRole('checkbox'));

    fireEvent.click(screen.getByRole('button', { name: /^Send 1 message/ }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent!.docNos).toEqual(['HC-SO-BED']);
    expect(sent!.excludeDocNos).toEqual(['HC-SO-SOFA']);
  });
});
