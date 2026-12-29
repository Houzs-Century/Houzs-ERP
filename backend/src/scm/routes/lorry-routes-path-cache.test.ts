import { afterEach, expect, it, vi } from 'vitest';
import { GOOGLE_CACHE_DAYS } from '../lib/google-cache-expiry';

vi.mock('../middleware/auth', () => ({ supabaseAuth: (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock('../lib/road-route', async (real) => ({
  ...(await real<typeof import('../lib/road-route')>()),
  roadPath: async () => ({ ok: true, polyline: 'abc' }),
}));

afterEach(() => vi.unstubAllGlobals());

it('keeps a map line no longer than the Google window', async () => {
  const put = vi.fn(async (_url: string, _res: Response) => undefined);
  vi.stubGlobal('caches', { default: { match: async () => undefined, put } });
  const { lorryRoutes } = await import('./lorry-routes');
  const res = await lorryRoutes.request('/path', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ points: [{ lat: 3, lng: 101 }, { lat: 3.1, lng: 101.1 }] }),
  });
  expect(res.status).toBe(200);
  expect(put.mock.calls[0]?.[1].headers.get('cache-control')).toBe(`public, max-age=${GOOGLE_CACHE_DAYS * 86_400}`);
});
