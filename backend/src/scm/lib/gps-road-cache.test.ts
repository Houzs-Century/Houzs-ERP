import { afterEach, expect, it, vi } from 'vitest';
import { edgeChunkCache } from './gps-road-cache';
import { GOOGLE_CACHE_DAYS } from './google-cache-expiry';

afterEach(() => vi.unstubAllGlobals());

it('keeps a driven road chunk no longer than the Google window', async () => {
  const put = vi.fn(async (_url: string, _res: Response) => undefined);
  vi.stubGlobal('caches', { default: { put } });
  await edgeChunkCache('https://erp.test').put('k', []);
  expect(put.mock.calls[0]?.[1].headers.get('cache-control')).toBe(`public, max-age=${GOOGLE_CACHE_DAYS * 86_400}`);
});
