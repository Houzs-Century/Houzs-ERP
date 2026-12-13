import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

const anything = (): unknown => new Proxy(function stub() {}, { get: (_t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => 0 : anything()), apply: () => anything(), construct: () => anything() as object });
const fakeMap = anything();
const trafficSetMap = vi.fn();

vi.mock('@vis.gl/react-google-maps', () => ({
  APIProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  Map: ({ children }: { children: ReactNode }) => <>{children}</>,
  useMap: () => fakeMap,
  MapControl: ({ children }: { children: ReactNode }) => <>{children}</>,
  ControlPosition: { LEFT_BOTTOM: 6 },
}));

async function renderPanel(trafficToggle: boolean) {
  vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'test-key');
  vi.stubGlobal('google', { maps: new Proxy({}, { get: (_t, k) => (k === 'TrafficLayer' ? class { setMap = trafficSetMap; } : anything()) }) });
  vi.resetModules();
  const { DeliveryMapPanel } = await import('./DeliveryMapPanel');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const client = new QueryClient();
  const panel = (on: boolean) => <QueryClientProvider client={client}><DeliveryMapPanel title="Day map" onClose={() => {}} pins={[]} trafficToggle={on} /></QueryClientProvider>;
  const { rerender } = render(panel(trafficToggle));
  return (on: boolean) => rerender(panel(on));
}

afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); trafficSetMap.mockClear(); });

describe('DeliveryMapPanel live traffic', () => {
  test('off by default; ticking Traffic puts Google traffic on the map, unticking takes it off', async () => {
    await renderPanel(true);
    const box = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Traffic' });
    expect(box.checked).toBe(false);
    expect(trafficSetMap).not.toHaveBeenCalled();
    fireEvent.click(box);
    expect(trafficSetMap).toHaveBeenLastCalledWith(fakeMap);
    fireEvent.click(box);
    expect(trafficSetMap).toHaveBeenLastCalledWith(null);
  });

  test('leaving today takes the traffic off and comes back unticked', async () => {
    const setLive = await renderPanel(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Traffic' }));
    setLive(false);
    expect(trafficSetMap).toHaveBeenLastCalledWith(null);
    setLive(true);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Traffic' }).checked).toBe(false);
  });

  test('not offered on a map that is not live', async () => {
    await renderPanel(false);
    expect(screen.queryByRole('checkbox', { name: 'Traffic' })).toBeNull();
  });
});
