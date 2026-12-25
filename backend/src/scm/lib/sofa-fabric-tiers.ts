import { SOFA_PRICE_TIERS, type SofaPriceTier } from '../shared';
import { activeCompanyId, type CompanyScopeCtx } from './companyScope';
import { paginateAll } from './paginate-all';
import { posOwnsSellingCombos } from './pos-sofa-combos';

/** Which Price 1-4 each fabric sells a sofa at on the 2990 POS (owner
 *  2026-12-25). `byCode` is per fabric code, the colour a sofa is ordered in.
 *  `bySeries` is for a sofa whose colour is still open: the dearest tier among
 *  the colours the series still offers. A fabric in neither sells at Price 1. */
export type SofaFabricTiers = {
  byCode: ReadonlyMap<string, SofaPriceTier>;
  bySeries: ReadonlyMap<string, SofaPriceTier>;
};

/** Every fabric at Price 1: the companies that do not price sofas by fabric. */
export const EVERY_FABRIC_PRICE_1: SofaFabricTiers = { byCode: new Map(), bySeries: new Map() };

type FabricTierRow = {
  fabric_code?: unknown;
  is_active?: unknown;
  sofa_price_tier?: unknown;
  pos_sofa_price_tier?: unknown;
};

const text = (v: unknown): string => String(v ?? '').trim();
const isTier = (v: unknown): v is SofaPriceTier => (SOFA_PRICE_TIERS as readonly unknown[]).includes(v);
const rank = (tier: SofaPriceTier): number => SOFA_PRICE_TIERS.indexOf(tier);

/** The tiers as the POS and the order re-price both read them. The POS's own
 *  setting wins; a fabric nobody set on the POS follows Houzs's converter. A code
 *  with a live and a retired row reads the live one. */
export function sofaFabricTiersOf(
  fabrics: readonly FabricTierRow[],
  colours: readonly { fabric_id?: unknown; colour_id?: unknown; active?: unknown }[],
): SofaFabricTiers {
  const byCode = new Map<string, SofaPriceTier>();
  const live = new Set<string>();
  for (const f of fabrics) {
    const code = text(f.fabric_code);
    const tier = [f.pos_sofa_price_tier, f.sofa_price_tier].find(isTier);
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

/** The tier one order line's fabric sells at: its colour's, or its series' while
 *  the colour is open. No fabric yet is Price 1. */
export function sofaTierOfLine(tiers: SofaFabricTiers, variants: unknown): SofaPriceTier {
  const v = (variants ?? {}) as { fabricCode?: unknown; fabricId?: unknown };
  const code = text(v.fabricCode);
  return (code ? tiers.byCode.get(code) : tiers.bySeries.get(text(v.fabricId))) ?? 'PRICE_1';
}

/** The active company's fabric tiers; every fabric is Price 1 outside 2990.
 *  Throws on a read error: pricing a leather sofa at the ordinary fabric's price
 *  is worse than refusing the save. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST client, same as every SCM loader
export async function loadSofaFabricTiers(sb: any, c: CompanyScopeCtx): Promise<SofaFabricTiers> {
  if (!(await posOwnsSellingCombos(sb, c))) return EVERY_FABRIC_PRICE_1;
  const companyId = activeCompanyId(c);
  if (companyId == null) throw new Error('sofa fabric tiers: active company unresolved');
  const [fabrics, colours] = await Promise.all([
    paginateAll<FabricTierRow>((from, to) => sb.from('fabric_trackings')
      .select('fabric_code, is_active, sofa_price_tier, pos_sofa_price_tier').eq('company_id', companyId).order('id').range(from, to)),
    paginateAll<{ fabric_id: string; colour_id: string; active: boolean }>((from, to) => sb.from('fabric_colours')
      .select('fabric_id, colour_id, active').eq('company_id', companyId)
      .order('fabric_id').order('colour_id').range(from, to)),
  ]);
  const error = fabrics.error ?? colours.error;
  if (error) throw new Error(`sofa fabric tiers read failed: ${error.message}`);
  return sofaFabricTiersOf(fabrics.data ?? [], colours.data ?? []);
}
