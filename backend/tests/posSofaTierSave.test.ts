import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { patchPosSofaTierHandler } from '../src/scm/routes/fabric-tracking';

type Row = Record<string, unknown>;

function app(over: Row = {}) {
  const fabrics: Row[] = [
    { id: 'MONZA_FL_113', company_id: 2, sofa_price_tier: 'PRICE_4', pos_sofa_price_tier: null, pos_bedframe_price_tier: null },
    { id: 'MONZA_FL_295', company_id: 2, sofa_price_tier: 'PRICE_4', pos_sofa_price_tier: null, pos_bedframe_price_tier: null },
    { id: 'MONZA_FL_113', company_id: 1, sofa_price_tier: 'PRICE_4', pos_sofa_price_tier: null, pos_bedframe_price_tier: null },
  ];
  const from = () => {
    let patch: Row = {};
    const tests: Array<(r: Row) => boolean> = [];
    const q = {
      update: (p: Row) => { patch = p; return q; },
      in: (col: string, values: unknown[]) => { tests.push((r) => values.includes(r[col])); return q; },
      eq: (col: string, value: unknown) => { tests.push((r) => r[col] === value); return q; },
      select: async () => {
        const hit = fabrics.filter((r) => tests.every((t) => t(r)));
        for (const r of hit) Object.assign(r, patch);
        return { data: hit.map((r) => ({ id: r.id })), error: null };
      },
    };
    return q;
  };
  const hono = new Hono();
  hono.use('*', async (c, next) => {
    for (const [key, value] of Object.entries({
      supabase: { from }, companyId: 2, companyCode: '2990', allowedCompanyIds: [2],
      houzsUser: { id: 42, name: 'Loo', permissions: ['scm.config.write'] }, ...over,
    })) c.set(key as never, value as never);
    await next();
  });
  hono.patch('/', patchPosSofaTierHandler as never);
  const send = async (body: Row) => {
    const res = await hono.request('/', { method: 'PATCH', body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Row };
  };
  return { fabrics, send };
}

describe('PATCH /fabric-tracking/pos-sofa-tier', () => {
  it('sets the selling tier of every fabric named, and leaves the cost tier and the other company alone', async () => {
    const { fabrics, send } = app();
    expect(await send({ ids: ['MONZA_FL_113', 'MONZA_FL_295'], tier: 'PRICE_3' })).toEqual({ status: 200, body: { ok: true, updated: 2 } });
    expect(fabrics.map((f) => [f.sofa_price_tier, f.pos_sofa_price_tier])).toEqual([
      ['PRICE_4', 'PRICE_3'], ['PRICE_4', 'PRICE_3'], ['PRICE_4', null],
    ]);
  });

  it('sets a bedframe\'s level apart from a sofa\'s, each of the six', async () => {
    const { fabrics, send } = app();
    expect((await send({ ids: ['MONZA_FL_113'], tier: 'PRICE_FTL', category: 'BEDFRAME' })).status).toBe(200);
    expect((await send({ ids: ['MONZA_FL_113'], tier: 'PRICE_HTL', category: 'SOFA' })).status).toBe(200);
    expect(fabrics.map((f) => [f.pos_sofa_price_tier, f.pos_bedframe_price_tier])).toEqual([['PRICE_HTL', 'PRICE_FTL'], [null, null], [null, null]]);
  });

  it.each([
    ['a category that is not priced by fabric', { ids: ['MONZA_FL_113'], tier: 'PRICE_1', category: 'MATTRESS' }, {}, 400],
    ['an empty category', { ids: ['MONZA_FL_113'], tier: 'PRICE_1', category: null }, {}, 400],
    ['a tier that does not exist', { ids: ['MONZA_FL_113'], tier: 'PRICE_5' }, {}, 400],
    ['no fabric', { ids: [], tier: 'PRICE_1' }, {}, 400],
    ['a fabric that is not 2990\'s', { ids: ['NOPE'], tier: 'PRICE_1' }, {}, 404],
    ['a caller who may not write prices', { ids: ['MONZA_FL_113'], tier: 'PRICE_1' }, { houzsUser: { id: 7, permissions: [] } }, 403],
    ['another company', { ids: ['MONZA_FL_113'], tier: 'PRICE_1' }, { companyId: 1, companyCode: 'HOUZS', allowedCompanyIds: [1] }, 404],
  ])('refuses %s', async (_what, body, over, status) => {
    const { fabrics, send } = app(over);
    expect((await send(body)).status).toBe(status);
    expect(fabrics.every((f) => f.pos_sofa_price_tier === null && f.pos_bedframe_price_tier === null)).toBe(true);
  });
});
