import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { posSofaCombosCreateHandler, posSofaCombosEditHandler, validateTierPrices } from '../src/scm/routes/pos-sofa-combos';
import { posComboToEngine, type PosComboRow } from '../src/scm/lib/pos-sofa-combos';

type Row = Record<string, unknown>;

const stored = (over: Partial<PosComboRow> = {}): PosComboRow => ({
  id: 'c1', company_id: 2, base_model: 'Annsa', modules: [['2A(LHF)'], ['L(RHF)']], tier: 'PRICE_2',
  selling_prices_by_height: { 24: 380000 }, pwp_prices_by_height: {},
  tier_prices: { PRICE_4: { selling_prices_by_height: { 24: 800000 }, pwp_prices_by_height: { 24: 750000 } } },
  default_free_gifts: [], label: null, effective_from: '2026-12-01', deleted_at: null, notes: null,
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', created_by: null, created_by_name: null, ...over,
});

function app(row: PosComboRow | null) {
  const saved: Row[] = [];
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: row, error: null }) };
  const sb = {
    from: () => query,
    rpc: async (_name: string, args: { p_row: Row }) => { saved.push(args.p_row); return { data: { ...stored(), ...args.p_row }, error: null }; },
  };
  const hono = new Hono();
  hono.use('*', async (c, next) => {
    for (const [key, value] of Object.entries({
      supabase: sb, companyId: 2, companyCode: '2990', allowedCompanyIds: [2], user: { id: 'u' },
      houzsUser: { id: 42, name: 'Loo', permissions: ['scm.config.write'] },
    })) c.set(key as never, value as never);
    await next();
  });
  hono.post('/', posSofaCombosCreateHandler as never);
  hono.put('/:id', posSofaCombosEditHandler as never);
  const send = async (method: string, path: string, body: Row) => {
    const res = await hono.request(path, { method, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Row };
  };
  return { saved, send };
}

const LEATHER = { PRICE_4: { sellingPricesByHeight: { 24: 820000 }, pwpPricesByHeight: { 24: null } } };
const NEW = { baseModel: 'Annsa', modules: [['2A(LHF)'], ['L(RHF)']], tier: 'PRICE_2', effectiveFrom: '2026-12-25' };

describe('a POS combo priced at more than one fabric tier', () => {
  it('saves each tier on the one row and answers with it', async () => {
    const { saved, send } = app(null);
    const res = await send('POST', '/', { ...NEW, sellingPricesByHeight: { 24: 380000 }, tierPrices: LEATHER });
    expect(res.status).toBe(201);
    expect(saved[0]!.tier_prices).toEqual({ PRICE_4: { selling_prices_by_height: { 24: 820000 }, pwp_prices_by_height: { 24: null } } });
    expect(res.body.tierPrices).toEqual(LEATHER);
  });

  it('can be priced for leather only, but not for nothing', async () => {
    const { send } = app(null);
    expect((await send('POST', '/', { ...NEW, sellingPricesByHeight: { 24: null }, tierPrices: LEATHER })).status).toBe(201);
    const none = await send('POST', '/', { ...NEW, sellingPricesByHeight: { 24: null }, tierPrices: { PRICE_4: { sellingPricesByHeight: { 24: null } } } });
    expect(none).toMatchObject({ status: 400, body: { error: 'selling_prices_all_null' } });
  });

  // A page opened before 2990's usual prices moved to Price 2 (owner 2026-12-25) has them under Price 1.
  it('asks a page from before the move to refresh, rather than file an ordinary price under Price 1', async () => {
    const { saved, send } = app(stored());
    const refresh = { message: expect.stringContaining('Refresh this page') };
    expect(await send('POST', '/', { ...NEW, tier: 'PRICE_1', sellingPricesByHeight: { 24: 380000 } }))
      .toMatchObject({ status: 409, body: { error: 'pos_page_out_of_date', ...refresh } });
    expect(await send('PUT', '/c1', { sellingPricesByHeight: { 24: 390000 }, tierPrices: { PRICE_2: { sellingPricesByHeight: { 24: 380000 } } }, effectiveFrom: '2026-12-25' }))
      .toMatchObject({ status: 400, body: { error: 'tier_prices_invalid', ...refresh } });
    expect(saved).toEqual([]);
  });

  it('an edit from a tablet that knows no tier prices keeps them', async () => {
    const { saved, send } = app(stored());
    await send('PUT', '/c1', { sellingPricesByHeight: { 24: 390000 }, effectiveFrom: '2026-12-25' });
    expect(saved[0]).toMatchObject({ selling_prices_by_height: { 24: 390000 }, tier_prices: stored().tier_prices });
  });

  it('an edit that clears a tier removes it', async () => {
    const { saved, send } = app(stored());
    await send('PUT', '/c1', { effectiveFrom: '2026-12-25', tierPrices: { PRICE_4: { sellingPricesByHeight: { 24: null }, pwpPricesByHeight: { 24: null } } } });
    expect(saved[0]!.tier_prices).toEqual({});
  });

  // 2990 owner 2026-12-27: HTL and FTL are levels of their own, and a page opened before does not know them.
  it('an edit from a page that does not name the thick leathers keeps what they are priced at', async () => {
    const thick = { PRICE_HTL: { selling_prices_by_height: { 24: 470000 }, pwp_prices_by_height: {} }, PRICE_FTL: { selling_prices_by_height: { 24: 690000 }, pwp_prices_by_height: {} } };
    const at = (sen: number | null) => ({ sellingPricesByHeight: { 24: sen }, pwpPricesByHeight: { 24: null } });
    const kept = app(stored({ tier_prices: { ...stored().tier_prices, ...thick } }));
    await kept.send('PUT', '/c1', { effectiveFrom: '2026-12-27', tierPrices: { PRICE_3: at(420000), PRICE_4: at(null) } });
    expect(kept.saved[0]!.tier_prices).toEqual({ PRICE_3: { selling_prices_by_height: { 24: 420000 }, pwp_prices_by_height: { 24: null } }, ...thick });
    const named = app(stored({ tier_prices: thick }));
    await named.send('PUT', '/c1', { effectiveFrom: '2026-12-27', tierPrices: { PRICE_HTL: at(480000), PRICE_FTL: at(null) } });
    expect(named.saved[0]!.tier_prices).toEqual({ PRICE_HTL: { selling_prices_by_height: { 24: 480000 }, pwp_prices_by_height: { 24: null } } });
  });

  it.each([
    [null], [[]], ['PRICE_4'], [{ PRICE_5: { sellingPricesByHeight: {} } }], [{ PRICE_4: null }],
    [{ PRICE_4: { sellingPricesByHeight: { 24: -1 } } }], [{ PRICE_2: { sellingPricesByHeight: { 24: 1 } } }],
  ])('refuses %j', (raw) => {
    expect(validateTierPrices(raw, 'PRICE_2')).toBeNull();
  });

  it('reaches the pricing engine under the combo\'s own id', () => {
    expect(posComboToEngine(stored())).toMatchObject({
      id: 'c1', pricesByHeight: { 24: 380000 },
      tierPrices: { PRICE_4: { pricesByHeight: { 24: 800000 }, pwpPricesByHeight: { 24: 750000 } } },
    });
    expect(posComboToEngine(stored({ tier_prices: null })).tierPrices).toEqual({});
  });
});
