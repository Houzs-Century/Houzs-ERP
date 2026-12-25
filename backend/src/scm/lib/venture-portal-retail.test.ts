import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../env';

let currentSb: ReturnType<typeof import('./fake-postgrest').fakeSb>;
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => currentSb }));

const { fakeSb } = await import('./fake-postgrest');
const { pushVenturePortalRetail, vpRetailUrl } = await import('./venture-portal-retail');
const { resetFeedFlagCache } = await import('./venture-portal-feed-flag');

type Row = Record<string, unknown>;
const ORDERS_URL = 'https://venture-portal-chi.vercel.app/api/erp/v1/sales-orders';
const RETAIL_URL = 'https://venture-portal-chi.vercel.app/api/erp/v1/retail-prices';
const env = {} as Env;

function db(opts: { flag?: string; state?: Row[]; digest?: string | null; url?: string } = {}) {
  const sb = fakeSb({
    app_config: [{ key: 'scm.venture_portal_feed', value: opts.flag ?? 'all' }],
    sync_config: [{ k: 'vp.url', v: opts.url ?? ORDERS_URL }, { k: 'vp.secret', v: 's'.repeat(48) }],
    venture_portal_retail_state: opts.state ?? [],
    companies: [{ id: 1 }, { id: 2 }],
  }, {});
  sb.rpcHandlers.vp_retail_digest = (a) => (Number(a.p_company_id) === 2 ? (opts.digest === undefined ? 'd-new' : opts.digest) : null);
  sb.rpcHandlers.vp_retail_snapshot = () => ({ digest: 'd-new', body: { companyId: 2, snapshotAt: 'now', products: [{ code: 'A' }], combos: [] } });
  return sb;
}
const answer = (status: number, body: unknown = { ok: true, outcome: 'applied' }) =>
  vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
const state = () => currentSb.tables.venture_portal_retail_state as Row[];

beforeEach(() => resetFeedFlagCache());

describe('the 2990 retail price push', () => {
  test('goes to the order feed`s sibling, once, for 2990 alone', async () => {
    currentSb = db();
    const post = answer(200);
    expect(await pushVenturePortalRetail(env, post)).toEqual({ companies: [{ companyId: 2, action: 'sent', httpStatus: 200, note: null }] });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toBe(RETAIL_URL);
    expect(new Headers(post.mock.calls[0]![1]!.headers).get('x-sync-secret')).toBe('s'.repeat(48));
    expect(state()).toEqual([expect.objectContaining({ company_id: 2, delivered_digest: 'd-new', last_outcome: 'sent' })]);
  });

  test('an unchanged list and one the portal refused are not sent again', async () => {
    for (const [row, action] of [
      [{ delivered_digest: 'd-new', last_digest: 'd-new', last_outcome: 'sent' }, 'unchanged'],
      [{ delivered_digest: null, last_digest: 'd-new', last_outcome: 'failed' }, 'refused_unchanged'],
    ] as const) {
      currentSb = db({ state: [{ company_id: 2, ...row }] });
      const post = answer(200);
      expect((await pushVenturePortalRetail(env, post)).companies[0]!.action).toBe(action);
      expect(post).not.toHaveBeenCalled();
    }
  });

  test('a receiver that is not there yet is tried again, and nothing is recorded as delivered', async () => {
    currentSb = db();
    const r = await pushVenturePortalRetail(env, answer(503, { error: 'x' }));
    expect(r.companies[0]!.action).toBe('retry');
    expect(state()[0]!.delivered_digest).toBeUndefined();
  });

  test('sends nothing while the feed is off, or to a URL it cannot derive', async () => {
    const post = answer(200);
    currentSb = db({ flag: 'off' });
    expect((await pushVenturePortalRetail(env, post)).skipped).toBe('feed_off');
    resetFeedFlagCache();
    currentSb = db({ url: 'https://example.com/other' });
    expect((await pushVenturePortalRetail(env, post)).skipped).toBe('retail_url_unknown');
    expect(post).not.toHaveBeenCalled();
    expect(vpRetailUrl('http://x.test/sales-orders')).toBeNull();
  });
});
