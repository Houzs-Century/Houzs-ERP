import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../env';

let currentSb: ReturnType<typeof import('./fake-postgrest').fakeSb>;
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => currentSb }));

const { fakeSb } = await import('./fake-postgrest');
const { pushVenturePortalRetail, resendVenturePortalRetail, vpRetailUrl } = await import('./venture-portal-retail');
const { resetFeedFlagCache } = await import('./venture-portal-feed-flag');

type Row = Record<string, unknown>;
const ORDERS_URL = 'https://venture-portal-chi.vercel.app/api/erp/v1/sales-orders';
const RETAIL_URL = 'https://venture-portal-chi.vercel.app/api/erp/v1/retail-prices';
const env = {} as Env;

const OLD_BODY: Row = { companyId: 2, snapshotAt: 'now', products: [{ code: 'A' }], combos: [] };
const BODY_WITH_LEVELS: Row = {
  ...OLD_BODY,
  products: [{ code: 'A', levelPrices: [{ height: '24', level: 'PRICE_2', priceSen: 1 }, { height: '24', level: 'PRICE_4', priceSen: 2 }] }, { code: 'B' }],
  combos: [{ id: 'k', levelPricesSen: { PRICE_2: { 24: 3, 30: 4 }, PRICE_4: { 24: 5 } } }],
  fabrics: [{ code: 'AA-05' }],
  promotions: [{ id: 'r1' }, { id: 'r2' }],
  delivery: { baseSen: 1, crossCategorySen: 1, rules: [{ id: 's1' }] },
  orderAddOns: [{ id: 'a1' }],
};
const KEPT_ALL = { ok: true, outcome: 'applied', levelPrices: 2, comboLevelPrices: 3, fabrics: 1, promotions: 2, deliveryRules: 1, orderAddOns: 1 };

function db(opts: { flag?: string; state?: Row[]; digest?: string | null; url?: string; body?: Row } = {}) {
  const sb = fakeSb({
    app_config: [{ key: 'scm.venture_portal_feed', value: opts.flag ?? 'all' }],
    sync_config: [{ k: 'vp.url', v: opts.url ?? ORDERS_URL }, { k: 'vp.secret', v: 's'.repeat(48) }],
    venture_portal_retail_state: opts.state ?? [],
    companies: [{ id: 1 }, { id: 2 }],
  }, {});
  sb.rpcHandlers.vp_retail_digest = (a) => (Number(a.p_company_id) === 2 ? (opts.digest === undefined ? 'd-new' : opts.digest) : null);
  sb.rpcHandlers.vp_retail_snapshot = () => ({ digest: 'd-new', body: opts.body ?? OLD_BODY });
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

  test('a 200 that does not say the new parts were kept is not a delivery: the list goes again', async () => {
    currentSb = db({ body: BODY_WITH_LEVELS, state: [{ company_id: 2, delivered_digest: 'd-old', last_digest: 'd-old', last_outcome: 'sent' }] });
    const older = answer(200, { ok: true, outcome: 'applied', products: 2, combos: 1 });
    const [r] = (await pushVenturePortalRetail(env, older)).companies;
    expect(r).toMatchObject({ action: 'retry', httpStatus: 200, note: expect.stringContaining('did not keep levelPrices, comboLevelPrices, fabrics, promotions, deliveryRules, orderAddOns') });
    expect(state()[0]).toMatchObject({ delivered_digest: null, last_outcome: 'retry' });
    const ready = answer(200, KEPT_ALL);
    expect((await pushVenturePortalRetail(env, ready)).companies[0]).toMatchObject({ action: 'sent', note: null });
    expect(ready).toHaveBeenCalledTimes(1);
    expect(state()[0]).toMatchObject({ delivered_digest: 'd-new', last_outcome: 'sent', last_error: null, portal_result: KEPT_ALL });
  });

  test('a part with nothing in it is not waited for: no promotion running is a delivery too', async () => {
    currentSb = db({ body: { ...BODY_WITH_LEVELS, promotions: [], delivery: null, orderAddOns: [] } });
    const answered = { ok: true, outcome: 'applied', levelPrices: 2, comboLevelPrices: 3, fabrics: 1, promotions: 0, deliveryRules: 0, orderAddOns: 0 };
    expect((await pushVenturePortalRetail(env, answer(200, answered))).companies[0]).toMatchObject({ action: 'sent', note: null });
  });

  test('parts the portal kept fewer of are delivered, and the record says how many', async () => {
    currentSb = db({ body: BODY_WITH_LEVELS });
    const [r] = (await pushVenturePortalRetail(env, answer(200, { ...KEPT_ALL, comboLevelPrices: 1 }))).companies;
    expect(r).toMatchObject({ action: 'sent', note: 'the portal kept 1 of 3 comboLevelPrices' });
    expect(state()[0]).toMatchObject({ delivered_digest: 'd-new', last_error: 'the portal kept 1 of 3 comboLevelPrices' });
  });

  test('Send again sends a list the portal already holds, and one it refused', async () => {
    for (const row of [{ delivered_digest: 'd-new', last_digest: 'd-new', last_outcome: 'sent' }, { delivered_digest: null, last_digest: 'd-new', last_outcome: 'failed' }]) {
      currentSb = db({ state: [{ company_id: 2, ...row }] });
      const post = answer(200);
      expect((await resendVenturePortalRetail(env, post)).companies[0]!.action).toBe('sent');
      expect(post).toHaveBeenCalledTimes(1);
    }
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
