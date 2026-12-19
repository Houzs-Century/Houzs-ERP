import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const { authedFetch, serviceNotify } = vi.hoisted(() => ({ authedFetch: vi.fn(), serviceNotify: vi.fn() }));
vi.mock('./authed-fetch', () => ({ authedFetch }));
vi.mock('./dialog-service', () => ({ serviceNotify }));
const { useDeletePurchaseInvoiceItem, usePostPurchaseInvoice } = await import('./purchase-invoice-queries');

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{children}</QueryClientProvider>;
}
const post = () => renderHook(() => usePostPurchaseInvoice(), { wrapper }).result.current.mutateAsync('pi-1');
const removeLine = () => renderHook(() => useDeletePurchaseInvoiceItem(), { wrapper }).result.current.mutateAsync({ id: 'pi-1', itemId: 'l-1' });

beforeEach(() => { authedFetch.mockReset(); serviceNotify.mockReset().mockResolvedValue(undefined); });

describe('posting a purchase invoice', () => {
  test('a refused journal raises an error dialog naming the reason', async () => {
    authedFetch.mockResolvedValue({ purchaseInvoice: {}, ledger: { posted: false, status: 'group_unbound', reason: 'Group SOFA has no purchase account.' } });
    const res = await post();
    expect(res.ledger?.posted).toBe(false);
    expect(serviceNotify).toHaveBeenCalledTimes(1);
    const arg = serviceNotify.mock.calls[0][0] as { title: string; body: string; tone: string };
    expect(arg.tone).toBe('error');
    expect(arg.body).toMatch(/^The AP liability is NOT in the ledger yet: Group SOFA has no purchase account\./);
  });

  test('a written journal raises nothing', async () => {
    authedFetch.mockResolvedValue({ purchaseInvoice: {}, ledger: { posted: true, status: 'posted', jeNo: 'JE-1' } });
    await post();
    expect(serviceNotify).not.toHaveBeenCalled();
  });

  test('migrated paperwork raises nothing', async () => {
    authedFetch.mockResolvedValue({ purchaseInvoice: {}, ledger: { posted: false, status: 'migrated_source', reason: null } });
    await post();
    expect(serviceNotify).not.toHaveBeenCalled();
  });
});

describe('removing a purchase invoice line', () => {
  test('a ledger that could not follow is said', async () => {
    authedFetch.mockResolvedValue({ ok: true, ledger: { posted: false, status: 'line_ungrouped', reason: null, stale: true } });
    await removeLine();
    expect(serviceNotify).toHaveBeenCalledTimes(1);
    expect((serviceNotify.mock.calls[0][0] as { body: string }).body).toMatch(/^The ledger still shows this invoice as it was before this change/);
  });

  test('an answer with nothing to say stays quiet, the old empty 204 included', async () => {
    authedFetch.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce(undefined);
    await removeLine();
    await removeLine();
    expect(serviceNotify).not.toHaveBeenCalled();
  });
});
