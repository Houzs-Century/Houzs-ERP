import { GOOGLE_CACHE_DAYS } from './google-cache-expiry';
import type { ChunkCache, Point } from './gps-road-track';

/** Each road chunk kept in the edge cache by its own points, for the shared Google window. */
export function edgeChunkCache(origin: string): ChunkCache {
  const url = (key: string) => `${origin}/__gps-road-cache/v1?${encodeURIComponent(key)}`;
  return {
    async get(key) {
      try {
        const hit = await caches.default.match(url(key));
        return hit ? ((await hit.json()) as Point[] | null) : undefined;
      } catch {
        return undefined;
      }
    },
    async put(key, road) {
      try {
        await caches.default.put(url(key), new Response(JSON.stringify(road), {
          headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${GOOGLE_CACHE_DAYS * 86_400}` },
        }));
      } catch { }
    },
  };
}
