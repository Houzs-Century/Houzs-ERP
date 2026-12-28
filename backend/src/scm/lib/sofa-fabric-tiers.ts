import { ORDINARY_SOFA_TIER, SOFA_PRICE_TIERS, type SofaPriceTier } from '../shared';
import { activeCompanyId, type CompanyScopeCtx } from './companyScope';
import { paginateAll } from './paginate-all';
import { posOwnsSellingCombos } from './pos-sofa-combos';

/** The level each fabric sells at on the 2990 POS. `byCode` is per fabric code, the
 *  colour a line is ordered in. `bySeries` is for a line whose colour is still open:
 *  the dearest level among the colours the series still offers. A fabric in neither
 *  sells as an ordinary one. */
export type FabricTiers = {
  byCode: ReadonlyMap<string, SofaPriceTier>;
  bySeries: ReadonlyMap<string, SofaPriceTier>;
};

/** What the POS prices by fabric (2990 owner 2026-12-25; bedframes 2026-12-27, with a
 *  level of their own because the two are sometimes sold at different ones). */
export type PricedByFabric = 'SOFA' | 'BEDFRAME';
export type FabricPriceLevels = Readonly<Record<PricedByFabric, FabricTiers>>;

/** A level as a person reads it: Price 1-6 with the leather it is for. */
export const PRICE_LEVEL_NAME: Readonly<Record<SofaPriceTier, string>> = {
  PRICE_1: 'Price 1', PRICE_2: 'Price 2', PRICE_3: 'Price 3 (HL)', PRICE_HTL: 'Price 4 (HTL)', PRICE_4: 'Price 5 (FL)', PRICE_FTL: 'Price 6 (FTL)',
};

type FabricTierRow = {
  fabric_code?: unknown;
  is_active?: unknown;
  sofa_price_tier?: unknown;
  pos_sofa_price_tier?: unknown;
  pos_bedframe_price_tier?: unknown;
};
type ColourRow = { fabric_id?: unknown; colour_id?: unknown; active?: unknown };

const text = (v: unknown): string => String(v ?? '').trim();
const isTier = (v: unknown): v is SofaPriceTier => (SOFA_PRICE_TIERS as readonly unknown[]).includes(v);
const rank = (tier: SofaPriceTier): number => SOFA_PRICE_TIERS.indexOf(tier);

/** The levels as the POS and the order re-price both read them. The POS's own
 *  setting wins; a fabric nobody set on the POS follows Houzs's converter, and its
 *  bedframe level follows its sofa one. A code with a live and a retired row reads
 *  the live one. */
export function fabricPriceLevelsOf(fabrics: readonly FabricTierRow[], colours: readonly ColourRow[]): FabricPriceLevels {
  const asSofa = (f: FabricTierRow): unknown[] => [f.pos_sofa_price_tier, f.sofa_price_tier];
  return {
    SOFA: tiersOf(fabrics, colours, asSofa),
    BEDFRAME: tiersOf(fabrics, colours, (f) => [f.pos_bedframe_price_tier, ...asSofa(f)]),
  };
}

function tiersOf(fabrics: readonly FabricTierRow[], colours: readonly ColourRow[], settings: (f: FabricTierRow) => unknown[]): FabricTiers {
  const byCode = new Map<string, SofaPriceTier>();
  const live = new Set<string>();
  for (const f of fabrics) {
    const code = text(f.fabric_code);
    const tier = settings(f).find(isTier);
    const active = f.is_active === true;
    if (!code || (live.has(code) && !active)) continue;
    if (active) live.add(code);
    if (tier) byCode.set(code, tier);
    else byCode.delete(code);
  }
  const bySeries = new Map<string, SofaPriceTier>();
  for (const c of colours) {
    const series = text(c.fabric_id);
    const code = text(c.colour_id);
    const tier = byCode.get(code);
    if (c.active !== true || !series || !tier || !live.has(code)) continue;
    const best = bySeries.get(series);
    if (!best || rank(tier) > rank(best)) bySeries.set(series, tier);
  }
  return { byCode, bySeries };
}

/** The level one order line's fabric sells at: its colour's, or its series' while the
 *  colour is open. No fabric yet is an ordinary one. Null = this line is not priced by
 *  fabric: another category, or another company. */
export function priceLevelOfLine(levels: FabricPriceLevels | null, category: string | null | undefined, variants: unknown): SofaPriceTier | null {
  const tiers = levels?.[String(category ?? '').toUpperCase() as PricedByFabric];
  if (!tiers) return null;
  const v = (variants ?? {}) as { fabricCode?: unknown; fabricId?: unknown };
  const code = text(v.fabricCode);
  return (code ? tiers.byCode.get(code) : tiers.bySeries.get(text(v.fabricId))) ?? ORDINARY_SOFA_TIER;
}

/** The level a POS page is told. One that does not ask for all six is from before there
 *  were six (2990 owner 2026-12-27) and would show RM 0 for the two it does not know, so
 *  it is told the thinner leather's, which it did show. The order is still re-priced at
 *  the real one, and the POS then offers that price. */
export const levelForPos = (tier: SofaPriceTier | null | undefined, priceLevels: string | null | undefined): SofaPriceTier | null => {
  if (!tier || priceLevels === '6') return tier ?? null;
  return tier === 'PRICE_HTL' ? 'PRICE_3' : tier === 'PRICE_FTL' ? 'PRICE_4' : tier;
};

/** The active company's fabric levels; null outside 2990, which alone prices by fabric.
 *  Throws on a read error: pricing a leather sofa at the ordinary fabric's price is worse
 *  than refusing the save. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST client, same as every SCM loader
export async function loadFabricPriceLevels(sb: any, c: CompanyScopeCtx): Promise<FabricPriceLevels | null> {
  if (!(await posOwnsSellingCombos(sb, c))) return null;
  const companyId = activeCompanyId(c);
  if (companyId == null) throw new Error('fabric price levels: active company unresolved');
  const [fabrics, colours] = await Promise.all([
    paginateAll<FabricTierRow>((from, to) => sb.from('fabric_trackings')
      .select('fabric_code, is_active, sofa_price_tier, pos_sofa_price_tier, pos_bedframe_price_tier').eq('company_id', companyId).order('id').range(from, to)),
    paginateAll<{ fabric_id: string; colour_id: string; active: boolean }>((from, to) => sb.from('fabric_colours')
      .select('fabric_id, colour_id, active').eq('company_id', companyId)
      .order('fabric_id').order('colour_id').range(from, to)),
  ]);
  const error = fabrics.error ?? colours.error;
  if (error) throw new Error(`fabric price levels read failed: ${error.message}`);
  return fabricPriceLevelsOf(fabrics.data ?? [], colours.data ?? []);
}
