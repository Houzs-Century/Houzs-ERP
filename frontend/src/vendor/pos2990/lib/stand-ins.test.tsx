import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

afterEach(cleanup);

const erp = vi.hoisted(() => ({
  read: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({})),
  token: 'session-token',
}));
vi.mock('../../scm/lib/authed-fetch', () => ({
  API_URL: 'https://erp.test/api/scm',
  authedFetch: erp.read,
}));
vi.mock('../../../lib/authToken', () => ({ readAuthToken: () => erp.token }));

import { authedFetch, bearerToken, POS_2990_COMPANY_ID } from './apiClient';
import { COMMISSION_API_URL } from './commission-api-url';
import { commissionOrderHref } from './commission-order-link';
import { useFabricLibrary, useMfgCatalog } from './queries';
import { useAllStaff } from './staff';
import { useVenues } from './so-maintenance/venues-queries';

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

beforeEach(() => {
  erp.read.mockReset();
  erp.token = 'session-token';
});

describe('the ERP stand-ins for 2990 POS modules', () => {
  it('read every /api/scm path as 2990, keeping the caller headers', async () => {
    erp.read.mockResolvedValueOnce({ ok: 1 });
    await authedFetch('/venues', { headers: { accept: 'application/json' } });
    expect(erp.read).toHaveBeenCalledWith('/venues', {
      headers: { accept: 'application/json', 'X-Company-Id': POS_2990_COMPANY_ID },
    });
    expect(POS_2990_COMPANY_ID).toBe('2');
  });

  it('open an order from the report on the ERP order page', () => {
    expect(commissionOrderHref('2990-SO-2612-008')).toBe('/scm/sales-orders/2990-SO-2612-008');
  });

  it('send the scheme through the ERP route that forwards to 2990', () => {
    expect(COMMISSION_API_URL).toBe('https://erp.test/api/scm/hr/pos-2990');
  });

  it('hand over the session token, and nothing when signed out', async () => {
    expect(await bearerToken()).toBe('session-token');
    erp.token = '';
    expect(await bearerToken()).toBeNull();
  });

  it('keep the catalogue to SKUs whose Model is switched on', async () => {
    erp.read.mockResolvedValueOnce({
      products: [
        { id: 'a', code: 'SOFA-1', name: 'Sofa 1', category: 'SOFA', model_id: 'm1', product_models: { active: true } },
        { id: 'b', code: 'SOFA-2', name: 'Sofa 2', category: 'SOFA', model_id: 'm2', product_models: [{ active: false }] },
        { id: 'c', code: 'ACC-1', name: 'Pillow', category: 'ACCESSORY', model_id: null, product_models: null },
      ],
    });
    const { result } = renderHook(() => useMfgCatalog(), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(erp.read).toHaveBeenCalledWith('/pos-pools/mfg-catalog?slim=1', expect.anything());
    expect(result.current.data?.map((r) => r.code)).toEqual(['SOFA-1', 'ACC-1']);
    expect(result.current.data?.[0]).toEqual({ id: 'a', code: 'SOFA-1', name: 'Sofa 1', category: 'SOFA', modelId: 'm1' });
  });

  it('keep active fabrics in the POS order, with no tier read as none', async () => {
    erp.read.mockResolvedValueOnce({
      fabrics: [
        { id: 'EM', label: 'EM', tier: 'standard', defaultSurcharge: 0, active: true, sortOrder: 2, sofaTier: 'PRICE_2' },
        { id: 'OLD', label: 'OLD', tier: 'standard', defaultSurcharge: 0, active: false, sortOrder: 0 },
        { id: 'D', label: 'D', tier: 'standard', defaultSurcharge: 0, active: true, sortOrder: 1 },
      ],
    });
    const { result } = renderHook(() => useFabricLibrary(), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.map((r) => [r.id, r.sofaTier, r.bedframeTier])).toEqual([
      ['D', null, null],
      ['EM', 'PRICE_2', null],
    ]);
  });

  it("list 2990's active staff by name", async () => {
    erp.read.mockResolvedValueOnce({
      staff: [{ id: '2', name: 'Zed' }, { id: '1', name: 'Amy' }, { id: '3', name: 'Gone', active: false }],
    });
    const { result } = renderHook(() => useAllStaff(), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(erp.read).toHaveBeenCalledWith('/staff/pickable', expect.anything());
    expect(result.current.data).toEqual([{ id: '1', name: 'Amy' }, { id: '2', name: 'Zed' }]);
  });

  it('ask for inactive venues only when told to', async () => {
    erp.read.mockResolvedValue({ venues: [] });
    const { result } = renderHook(() => useVenues({ includeInactive: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual([]));
    expect(erp.read).toHaveBeenCalledWith('/venues?active=false', expect.anything());
  });
});
