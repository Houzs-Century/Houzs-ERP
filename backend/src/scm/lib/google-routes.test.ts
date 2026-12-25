import { afterEach, describe, it, expect, vi } from 'vitest';
import { callRoutes } from './google-routes';

const stub = (status: number, body: string) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
const call = () => callRoutes('https://routes.googleapis.com/x', 'KEY', 'a', {});

afterEach(() => vi.unstubAllGlobals());

describe('callRoutes error body', () => {
  it('not JSON: keeps the HTTP status and reports the parse error', async () => {
    stub(502, 'Bad gateway');
    const r = await call();
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/^Routes API HTTP 502: unreadable error body/);
  });

  it('JSON error: reports the Google message', async () => {
    stub(403, JSON.stringify({ error: { message: 'API key not valid' } }));
    expect(await call()).toEqual({ ok: false, reason: 'Routes API HTTP 403: API key not valid' });
  });
});
