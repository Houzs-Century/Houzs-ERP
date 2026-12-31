import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const failing = new Set<string>();
const crew = (id: string, name: string) => ({ id, name, phone: '', ic_number: null, active: true });
const today = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
const answers: Partial<Record<string, () => unknown>> = {
  '/drivers': () => ({ drivers: [crew('d1', 'Driver One')] }),
  '/helpers': () => ({ helpers: [crew('h1', 'Helper One')] }),
  '/lorries': () => ({ lorries: [{ id: 'l1', plate: 'OWN 1', is_internal: true, active: true }] }),
  '/driver-leave': () => ({ leave: [{ id: 'v1', driverId: null, helperId: 'h1', startDate: today(), endDate: today(), reason: 'MC', createdAt: null }] }),
  '/trips/day': () => ({ date: today(), configured: true, warehouses: [], trips: [] }),
  '/delivery-planning': () => ({ orders: [], counts: {}, regions: [], band: { band: 1, page: 0, page_count: 1 } }),
};

vi.mock('../../../vendor/scm/lib/authed-fetch', async (original) => ({
  ...(await original<object>()),
  authedFetch: vi.fn((url: string) => {
    const path = url.split('?')[0]!;
    if (failing.has(path)) return Promise.reject(new Error('could not load'));
    return Promise.resolve(answers[path]?.() ?? []);
  }),
}));
vi.mock('../../../auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, name: 'Test', permissions: ['*'], position_capabilities: [] }, can: () => true, pageAccess: () => 'full' }),
}));
vi.mock('../../../components/scm-v2/DeliveryMapPanel', async (original) => ({
  ...(await original<object>()),
  DeliveryMapPanel: () => null,
}));

import { FleetDay } from '../FleetDay';
import { ToastProvider } from '../../../hooks/useToast';
import { ConfirmProvider } from '../../../vendor/scm/components/ConfirmDialog';
import { NotifyProvider } from '../../../vendor/scm/components/NotifyDialog';

beforeEach(() => {
  failing.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openPanel() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider><MemoryRouter><NotifyProvider><ConfirmProvider><FleetDay /></ConfirmProvider></NotifyProvider></MemoryRouter></ToastProvider>
    </QueryClientProvider>,
  );
  const heading = await screen.findByRole('heading', { name: 'Lorries and crew free' });
  return within(heading.closest('section')!);
}

test.each([
  ['/drivers', "Couldn't load the driver list.", 'Driver One'],
  ['/helpers', "Couldn't load the helper list. Some helpers on leave may be missing.", 'Helper One'],
  ['/lorries', "Couldn't load the lorry list.", 'OWN 1'],
])('the board says %s did not load, and Try again fills it in', async (path, said, name) => {
  failing.add(path);
  const panel = await openPanel();
  const line = await panel.findByText(said);
  expect(panel.queryByText(name)).toBeNull();
  failing.clear();
  fireEvent.click(within(line.closest('p')!).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(panel.getByText(name)).toBeTruthy());
  expect(panel.queryByRole('alert')).toBeNull();
});
