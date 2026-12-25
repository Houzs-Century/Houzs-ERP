import { describe, expect, it } from 'vitest';
import { loadSofaFabricTiers, sofaFabricTiersOf, sofaTierOfLine } from './sofa-fabric-tiers';

const fabric = (fabric_code: string, sofa_price_tier: string | null, pos_sofa_price_tier: string | null = null, is_active = true) =>
  ({ fabric_code, sofa_price_tier, pos_sofa_price_tier, is_active });
const colour = (fabric_id: string, colour_id: string, active = true) => ({ fabric_id, colour_id, active });

describe('which price tier a fabric sells a sofa at', () => {
  it('the tier set on the POS wins over the cost tier Houzs keeps', () => {
    const tiers = sofaFabricTiersOf([fabric('MONZA FL 113', 'PRICE_4', 'PRICE_3'), fabric('EM-01', 'PRICE_2')], []);
    expect(sofaTierOfLine(tiers, { fabricId: 'MONZA-FL', fabricCode: 'MONZA FL 113' })).toBe('PRICE_3');
    expect(sofaTierOfLine(tiers, { fabricId: 'EM', fabricCode: 'EM-01' })).toBe('PRICE_2');
  });

  it('no fabric, an unknown fabric and a fabric with no tier sell at the ordinary Price 2', () => {
    const tiers = sofaFabricTiersOf([fabric('CG-001', null)], [colour('CG', 'CG-001')]);
    for (const variants of [null, {}, { fabricCode: 'CG-001' }, { fabricCode: 'GONE' }, { fabricId: 'CG' }]) {
      expect(sofaTierOfLine(tiers, variants)).toBe('PRICE_2');
    }
  });

  it('while the colour is open, the dearest tier the series still offers', () => {
    const tiers = sofaFabricTiersOf(
      [fabric('MIX-1', 'PRICE_2'), fabric('MIX-2', 'PRICE_3'), fabric('MIX-3', 'PRICE_4', null, false), fabric('MIX-4', 'PRICE_4')],
      [colour('MIX', 'MIX-1'), colour('MIX', 'MIX-2'), colour('MIX', 'MIX-3'), colour('MIX', 'MIX-4', false)],
    );
    expect(sofaTierOfLine(tiers, { fabricId: 'MIX' })).toBe('PRICE_3');
    expect(sofaTierOfLine(tiers, { fabricId: 'MIX', fabricCode: 'MIX-1' })).toBe('PRICE_2');
  });

  it.each([[0, 1], [1, 0]])('a code with a live and a retired row reads the live one', (a, b) => {
    const twins = [fabric('HR805-90', 'PRICE_4', null, false), fabric('HR805-90', 'PRICE_2')];
    expect(sofaFabricTiersOf([twins[a]!, twins[b]!], []).byCode.get('HR805-90')).toBe('PRICE_2');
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

describe('loadSofaFabricTiers', () => {
  it('reads 2990 fabrics, and prices no other company\'s sofas by fabric', async () => {
    const ours = (await loadSofaFabricTiers(reader(TABLES), ctx('2990')))!;
    expect([ours.byCode.get('MONZA FL 113'), ours.bySeries.get('MONZA-FL')]).toEqual(['PRICE_4', 'PRICE_4']);
    const theirs = await loadSofaFabricTiers(reader(TABLES), ctx('HOUZS'));
    expect(theirs).toBeNull();
    expect(sofaTierOfLine(theirs, { fabricCode: 'MONZA FL 113' })).toBeNull();
  });

  it('refuses to guess when a read fails', async () => {
    await expect(loadSofaFabricTiers(reader(TABLES, 'fabric_colours'), ctx('2990'))).rejects.toThrow(/down/);
  });
});
