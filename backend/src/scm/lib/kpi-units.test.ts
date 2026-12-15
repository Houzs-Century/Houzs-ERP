import { describe, expect, it, vi } from 'vitest';
import type { PosKpiRule } from './pos-kpi-split';

vi.mock('./mfg-pricing-recompute', () => ({
  compartmentPricesFromRow: (rows: unknown) => rows,
  loadProductsByCodes: async (_sb: unknown, codes: string[]) => new Map(codes.map((c) => [c, { category: 'SOFA', model_id: null }])),
}));
const { loadKpiUnitsByDoc } = await import('./kpi-units');

const change = (kind: string, ref: string, starts_on: string, changes: Record<string, unknown>) =>
  ({ id: `${kind}${ref}${starts_on}`, kind, ref, starts_on, changes, applied_at: '2026-01-01' });
const PRICES = [
  change('amounts', '', '2000-01-01', { sofa_tier2_delta: 125, sofa_tier3_delta: 250, bedframe_tier2_delta: 0, bedframe_tier3_delta: 0 }),
  change('series', 'FAB-2', '2000-01-01', { sofa_tier: 'PRICE_2', bedframe_tier: null }),
  change('compartment', 'CNR', '2000-01-01', { tier2_delta: 250, tier3_delta: 500 }),
  change('special', 'Latex Seat', '2000-01-01', {
    selling_price_sen: 50_000, option_groups: [], compartment_prices: [{ compartment: 'CNR', sellingPriceSen: 100_000 }],
  }),
  change('amounts', '', '2027-01-01', { sofa_tier2_delta: 200 }),
  change('compartment', 'CNR', '2027-01-01', { tier2_delta: null, tier3_delta: null }),
  change('special', 'Latex Seat', '2027-01-01', { selling_price_sen: 60_000 }),
];
const { posKpiSenForDocs, posRuleFlags } = await import('./pos-kpi-split');

const FABRIC: PosKpiRule = { flagType: 'fabric', refs: ['FAB-2'], countsAsRevenue: false, effectiveFrom: null };
const LATEX: PosKpiRule = { flagType: 'special', refs: ['Latex Seat'], countsAsRevenue: false, effectiveFrom: null };

const line = (code: string, totalSen: number, variants: Record<string, unknown> = {}, qty = 1) => ({
  doc_no: 'SO-1', item_code: code, qty, total_sen: totalSen, special_order_price_sen: 0, item_group: 'sofa',
  variants: { fabricId: 'FAB-2', ...variants },
});

const read = async (lines: Array<Record<string, unknown>>, soDate = '2026-12-31') => {
  const table = (rows: Array<Record<string, unknown>>) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a PostgREST builder stand-in: every method hands itself back.
    const b: any = {
      select: () => b, eq: () => b, in: () => b, order: () => b,
      range: (from: number, to: number) => Promise.resolve({ data: rows.slice(from, to + 1), error: null }),
    };
    return b;
  };
  const rules = [FABRIC, LATEX];
  const sb = { from: (name: string) => table(name === 'upgrade_price_changes' ? PRICES : lines) };
  const { unitsByDoc } = await loadKpiUnitsByDoc(sb, new Map([['SO-1', soDate]]), 2, posRuleFlags(rules));
  const takenOut = (rule: PosKpiRule) => posKpiSenForDocs(['SO-1'], unitsByDoc, [rule], new Map());
  return { units: unitsByDoc.get('SO-1') ?? [], fabric: takenOut(FABRIC), latex: takenOut(LATEX) };
};

describe('loadKpiUnitsByDoc: one sofa is one unit, however it was keyed', () => {
  it('reads the loose pieces of a sofa keyed in the ERP as one sofa', async () => {
    const r = await read([line('AAA-1A(LHF)', 100_000), line('AAA-1NA', 80_000), line('AAA-2A(RHF)', 150_000)]);
    expect(r.units).toHaveLength(1);
    expect(r.units[0]).toMatchObject({ qty: 1, lineTotalSen: 330_000 });
    expect(r.fabric).toBe(12_500);
  });

  it('charges a loose corner sofa the corner price once', async () => {
    const r = await read([
      line('AAA-1A(LHF)', 100_000, { specials: ['Latex Seat'] }),
      line('AAA-CNR', 100_000),
      line('AAA-2A(RHF)', 150_000, { specials: ['Latex Seat'] }),
    ]);
    expect(r.units).toHaveLength(1);
    expect(r.fabric).toBe(25_000);
    expect(r.latex).toBe(100_000);
  });

  it('keeps two models, two fabrics and whole sofas apart', async () => {
    expect((await read([line('AAA-L(LHF)', 200_000), line('BBB-2A(RHF)', 150_000)])).units).toHaveLength(2);
    expect((await read([line('AAA-L(LHF)', 200_000), line('AAA-2A(RHF)', 150_000, { fabricId: 'FAB-9' })])).units).toHaveLength(2);
    expect((await read([line('AAA-3S', 200_000), line('AAA-2S', 150_000)])).fabric).toBe(25_000);
  });

  it('counts two sofas of one kind when every piece is there twice', async () => {
    expect((await read([line('AAA-L(LHF)', 400_000, {}, 2), line('AAA-2A(RHF)', 300_000, {}, 2)])).fabric).toBe(25_000);
    expect((await read([line('AAA-L(LHF)', 400_000, {}, 2), line('AAA-2A(RHF)', 150_000)])).fabric).toBe(12_500);
  });

  it('still reads a POS build by its buildKey', async () => {
    const r = await read([
      line('AAA-L(LHF)', 200_000, { buildKey: 'b1' }), line('AAA-2A(RHF)', 150_000, { buildKey: 'b1' }),
      line('AAA-L(LHF)', 200_000, { buildKey: 'b2' }), line('AAA-2A(RHF)', 150_000, { buildKey: 'b2' }),
    ]);
    expect(r.units).toHaveLength(2);
    expect(r.fabric).toBe(25_000);
  });

  it('takes out what the order was charged on its own day, whatever the price is now', async () => {
    const plain = [line('AAA-2S', 300_000, { specials: ['Latex Seat'] })];
    const corner = [line('AAA-1A(LHF)', 100_000, { specials: ['Latex Seat'] }), line('AAA-CNR', 200_000)];
    expect(await read(plain, '2026-12-31')).toMatchObject({ fabric: 12_500, latex: 50_000 });
    expect(await read(plain, '2027-01-01')).toMatchObject({ fabric: 20_000, latex: 60_000 });
    expect(await read(corner, '2026-12-31')).toMatchObject({ fabric: 25_000, latex: 100_000 });
    expect(await read(corner, '2027-01-01')).toMatchObject({ fabric: 20_000, latex: 100_000 });
  });

  it('takes nothing out for a free replacement', async () => {
    expect((await read([line('AAA-2S', 0)])).fabric).toBe(0);
  });
});
