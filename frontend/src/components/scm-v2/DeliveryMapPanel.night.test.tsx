import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DARK_MAP_STYLES, NIGHT_LAND, fleetMapStyles } from '../../vendor/scm/lib/fleet-map-view';

let baseMap: { styles?: unknown; backgroundColor?: string } = {};

vi.mock('@vis.gl/react-google-maps', () => ({
  APIProvider: ({ children }: { children: unknown }) => children,
  Map: (props: { styles?: unknown; backgroundColor?: string }) => { baseMap = props; return null; },
  useMap: () => null,
}));

async function openMap(theme: 'light' | 'dark', fleetLook: boolean) {
  document.documentElement.dataset.theme = theme;
  vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'test-key');
  vi.resetModules();
  const { DeliveryMapPanel } = await import('./DeliveryMapPanel');
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DeliveryMapPanel title="Day map" onClose={() => {}} pins={[]} trafficToggle={false} fleetLook={fleetLook} />
    </QueryClientProvider>,
  );
  return baseMap;
}

afterEach(() => { cleanup(); vi.unstubAllEnvs(); delete document.documentElement.dataset.theme; });

describe('Last Mile day map in dark mode', () => {
  test('the map is dark from the first moment, before its tiles arrive', async () => {
    const map = await openMap('dark', true);
    expect(map.styles).toEqual(DARK_MAP_STYLES);
    expect(map.backgroundColor).toBe(NIGHT_LAND);
  });

  test('light mode keeps the day map and Google\'s own loading colour', async () => {
    const map = await openMap('light', true);
    expect(map.styles).toEqual(fleetMapStyles(false, true));
    expect(map.backgroundColor).toBeUndefined();
  });

  test('a panel with the plain map is not changed by dark mode', async () => {
    const map = await openMap('dark', false);
    expect(map.styles).not.toEqual(DARK_MAP_STYLES);
    expect(map.backgroundColor).toBeUndefined();
  });
});
