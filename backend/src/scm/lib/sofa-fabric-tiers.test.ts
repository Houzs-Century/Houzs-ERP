import { describe, expect, it } from 'vitest';
import { fabricPriceLevelsOf, levelForPos, loadFabricPriceLevels, priceLevelOfLine } from './sofa-fabric-tiers';

const fabric = (fabric_code: string, sofa_price_tier: string | null, pos_sofa_price_tier: string | null = null, is_active = true, pos_bedframe_price_tier: string | null = null) =>
  ({ fabric_code, sofa_price_tier, pos_sofa_price_tier, pos_bedframe_price_tier, is_active });
const colour = (fabric_id: string, colour_id: string, active = true) => ({ fabric_id, colour_id, active });

describe('which price level a fabric sells a sofa at', () => {
  it('the level set on the POS wins over the cost tier Houzs keeps', () => {
    const levels = fabricPriceLevelsOf([fabric('MONZA FL 113', 'PRICE_4', 'PRICE_3'), fabric('EM-01', 'PRICE_2'), fabric('MONZA HTL 1', 'PRICE_4', 'PRICE_HTL')], []);
    expect(priceLevelOfLine(levels, 'SOFA', { fabricId: 'MONZA-FL', fabricCode: 'MONZA FL 113' })).toBe('PRICE_3');
    expect(priceLevelOfLine(levels, 'SOFA', { fabricId: 'EM', fabricCode: 'EM-01' })).toBe('PRICE_2');
    expect(priceLevelOfLine(levels, 'SOFA', { fabricCode: 'MONZA HTL 1' })).toBe('PRICE_HTL');
  });

  it('no fabric, an unknown fabric and a fabric with no level sell at the ordinary Price 2', () => {
    const levels = fabricPriceLevelsOf([fabric('CG-001', null)], [colour('CG', 'CG-001')]);
    for (const variants of [null, {}, { fabricCode: 'CG-001' }, { fabricCode: 'GONE' }, { fabricId: 'CG' }]) {
      for (const category of ['SOFA', 'BEDFRAME']) expect(priceLevelOfLine(levels, category, variants)).toBe('PRICE_2');
    }
  });

  it('while the colour is open, the dearest level the series still offers', () => {
    const levels = fabricPriceLevelsOf(
      [fabric('MIX-1', 'PRICE_2'), fabric('MIX-2', 'PRICE_3', 'PRICE_HTL'), fabric('MIX-3', 'PRICE_4', null, false), fabric('MIX-4', 'PRICE_4'), fabric('MIX-5', 'PRICE_3')],
      [colour('MIX', 'MIX-1'), colour('MIX', 'MIX-2'), colour('MIX', 'MIX-3'), colour('MIX', 'MIX-4', false), colour('MIX', 'MIX-5')],
    );
    expect(priceLevelOfLine(levels, 'SOFA', { fabricId: 'MIX' })).toBe('PRICE_HTL');
    expect(priceLevelOfLine(levels, 'SOFA', { fabricId: 'MIX', fabricCode: 'MIX-1' })).toBe('PRICE_2');
  });

  it.each([[0, 1], [1, 0]])('a code with a live and a retired row reads the live one', (a, b) => {
    const twins = [fabric('HR805-90', 'PRICE_4', null, false), fabric('HR805-90', 'PRICE_2')];
    expect(fabricPriceLevelsOf([twins[a]!, twins[b]!], []).SOFA.byCode.get('HR805-90')).toBe('PRICE_2');
  });
});

describe('a bedframe has a level of its own', () => {
  const levels = fabricPriceLevelsOf(
    [fabric('BF-01', 'PRICE_4', 'PRICE_3', true, 'PRICE_2'), fabric('MONZA FL 113', 'PRICE_4'), fabric('EM-01', 'PRICE_2', 'PRICE_3')],
    [colour('BF', 'BF-01'), colour('MONZA-FL', 'MONZA FL 113'), colour('EM', 'EM-01')],
  );

  it('and follows the sofa one where nobody set it', () => {
    const at = (variants: unknown) => ['SOFA', 'BEDFRAME'].map((category) => priceLevelOfLine(levels, category, variants));
    expect(at({ fabricCode: 'BF-01' })).toEqual(['PRICE_3', 'PRICE_2']);
    expect(at({ fabricId: 'BF' })).toEqual(['PRICE_3', 'PRICE_2']);
    expect(at({ fabricCode: 'MONZA FL 113' })).toEqual(['PRICE_4', 'PRICE_4']);
    expect(at({ fabricId: 'EM' })).toEqual(['PRICE_3', 'PRICE_3']);
  });

  it('and nothing else is priced by fabric', () => {
    for (const category of ['MATTRESS', 'ACCESSORY', 'FABRIC_ACCESSORY', 'SERVICE', '', null, undefined]) {
      expect(priceLevelOfLine(levels, category, { fabricCode: 'MONZA FL 113' })).toBeNull();
    }
  });
});

describe('levelForPos', () => {
  it('sends the thick leathers as the thin ones to a page that does not ask for six levels', () => {
    const levels = ['PRICE_1', 'PRICE_2', 'PRICE_3', 'PRICE_HTL', 'PRICE_4', 'PRICE_FTL'] as const;
    expect(levels.map((l) => levelForPos(l, '6'))).toEqual(levels);
    for (const asked of [undefined, null, '4']) {
      expect(levels.map((l) => levelForPos(l, asked))).toEqual(['PRICE_1', 'PRICE_2', 'PRICE_3', 'PRICE_3', 'PRICE_4', 'PRICE_4']);
    }
    expect(levelForPos(undefined, '6')).toBeNull();
  });
});

const reader = (tables: Record<string, unknown[]>, failing?: string) => ({
  from: (table: string) => {
    const q = {
      select: () => q, eq: () => q, order: () => q,
      range: async () => (table === failing ? { data: null, error: { message: 'down' } } : { data: tables[table] ?? [], error: null }),
    };
    return q;
  },
});
const ctx = (companyCode: string) => ({ get: (key: string) => ({ companyId: 2, companyCode } as Record<string, unknown>)[key] });
const TABLES = { fabric_trackings: [fabric('MONZA FL 113', 'PRICE_4')], fabric_colours: [colour('MONZA-FL', 'MONZA FL 113')] };

describe('loadFabricPriceLevels', () => {
  it('reads 2990 fabrics, and prices nothing of another company by fabric', async () => {
    const ours = (await loadFabricPriceLevels(reader(TABLES), ctx('2990')))!;
    expect([ours.SOFA.byCode.get('MONZA FL 113'), ours.BEDFRAME.bySeries.get('MONZA-FL')]).toEqual(['PRICE_4', 'PRICE_4']);
    const theirs = await loadFabricPriceLevels(reader(TABLES), ctx('HOUZS'));
    expect(theirs).toBeNull();
    for (const category of ['SOFA', 'BEDFRAME']) expect(priceLevelOfLine(theirs, category, { fabricCode: 'MONZA FL 113' })).toBeNull();
  });

  it('refuses to guess when a read fails', async () => {
    await expect(loadFabricPriceLevels(reader(TABLES, 'fabric_colours'), ctx('2990'))).rejects.toThrow(/down/);
  });
});
