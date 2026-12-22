import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { authedFetch, serviceNotify } = vi.hoisted(() => ({ authedFetch: vi.fn(), serviceNotify: vi.fn(async () => {}) }));
vi.mock('./authed-fetch', async (orig) => ({ ...(await orig<typeof import('./authed-fetch')>()), authedFetch }));
vi.mock('./dialog-service', async (orig) => ({ ...(await orig<typeof import('./dialog-service')>()), serviceNotify }));

import { useDeliveryRowMarks } from './delivery-row-mark';

function readMarks() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return renderHook(() => useDeliveryRowMarks(), { wrapper });
}

describe('reading the row marks', () => {
  beforeEach(() => { authedFetch.mockReset(); serviceNotify.mockClear(); });

  it('says nothing when the read succeeds', async () => {
    authedFetch.mockResolvedValue({ marks: [{ rowKey: 'so:DOC-1', colour: 'red' }] });
    const hook = readMarks();
    await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
    expect(hook.result.current.data?.get('so:DOC-1')).toBe('red');
    expect(serviceNotify).not.toHaveBeenCalled();
  });

  it('tells the person the colours did not load when the read fails', async () => {
    authedFetch.mockRejectedValue(new Error('HTTP 500'));
    const hook = readMarks();
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    await waitFor(() => expect(serviceNotify).toHaveBeenCalledTimes(1));
    expect(serviceNotify).toHaveBeenCalledWith({
      title: 'Row colours did not load',
      body: 'Coloured rows may be missing from this board. Reload the page to try again.',
      tone: 'error',
    });
  });
});
