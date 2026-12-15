import { describe, expect, it, vi } from 'vitest';
import type { PosKpiRule } from './pos-kpi-split';

vi.mock('./mfg-pricing-recompute', () => ({
  loadFabricTierAddonConfig: async () => ({ sofaTier2Delta: 125, sofaTier3Delta: 250, bedframeTier2Delta: 0, bedframeTier3Delta: 0 }),
  loadFabricSellingTiersByIds: async () => new Map([['FAB-2', { sofaTier: 'PRICE_2', bedframeTier: null }]]),
  loadProductsByCodes: async (_sb: unknown, codes: string[]) => new Map(codes.map((c) => [c, { category: 'SOFA', model_id: null }])),
  loadModelFabricTierOverrides: async () => new Map(),
  loadCompartmentFabricTierOverrides: async () => new Map([['CNR', { tier2Delta: 250, tier3Delta: 500 }]]),
  loadSpecialAddons: async () => [{
    code: 'Latex Seat', costPriceSen: 0, sellingPriceSen: 50_000, optionGroups: [],
    compartmentPrices: [{ compartment: 'CNR', sellingPriceSen: 100_000 }],
  }],
}));
const { loadKpiUnitsByDoc } = await import('./kpi-units');
const { posKpiSenForDocs, posRuleFlags } = await import('./pos-kpi-split');

const FABRIC: PosKpiRule = { flagType: 'fabric', refs: ['FAB-2'], countsAsRevenue: false, effectiveFrom: null };
const LATEX: PosKpiRule = { flagType: 'special', refs: ['Latex Seat'], countsAsRevenue: false, effectiveFrom: null };

const line = (code: string, totalSen: number, variants: Record<string, unknown> = {}, qty = 1) => ({
  doc_no: 'SO-1', item_code: code, qty, total_sen: totalSen, special_order_price_sen: 0, item_group: 'sofa',
  variants: { fabricId: 'FAB-2', ...variants },
});

const read = async (lines: Array<Record<string, unknown>>) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a PostgREST builder stand-in: every method hands itself back.
  const b: any = {
    select: () => b, eq: () => b, in: () => b, order: () => b,
    range: (from: number, to: number) => Promise.resolve({ data: lines.slice(from, to + 1), error: null }),
  };
  const rules = [FABRIC, LATEX];
  const { unitsByDoc } = await loadKpiUnitsByDoc({ from: () => b }, ['SO-1'], 2, posRuleFlags(rules));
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

  it('takes nothing out for a free replacement', async () => {
    expect((await read([line('AAA-2S', 0)])).fabric).toBe(0);
  });
});
