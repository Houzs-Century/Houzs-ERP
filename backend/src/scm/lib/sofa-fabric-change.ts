import {
  ORDINARY_SOFA_TIER,
  SOFA_PRICE_TIERS,
  comboAtPwpPrices,
  computeSofaSellingAtTier,
  distributeProportionally,
  normalizeCompartmentCode,
  sofaFabricTierChange,
  splitSofaCode,
  type Cell,
  type Rot,
  type SofaPriceTier,
} from '../shared';
import { activeCompanyId, scopeToCompany, type CompanyScopeCtx } from './companyScope';
import { loadModelSofaModulePrices } from './mfg-pricing-recompute';
import { loadSellingSofaCombos } from './pos-sofa-combos';
import { loadSofaFabricTiers, sofaTierOfLine } from './sofa-fabric-tiers';

type Variants = Record<string, unknown>;

/** The tier whose prices a stored sofa line was sold at. One sold at the ordinary
 *  Price 2 does not say, nor does one from before the usual prices moved there
 *  from Price 1 (2990 owner 2026-12-25). */
export function soldSofaTier(variants: Variants | null | undefined): SofaPriceTier {
  return SOFA_PRICE_TIERS.find((t) => t === variants?.sofaPriceTier) ?? ORDINARY_SOFA_TIER;
}

/** A sofa line's variants with the tier it is sold at, which a later change of
 *  fabric is priced from. `tier` null = this line was not priced as a build.
 *  Whatever the client says about it is dropped. */
export function withSoldSofaTier(variants: Variants | null | undefined, tier: SofaPriceTier | null): Variants {
  const { sofaPriceTier: _said, ...rest } = variants ?? {};
  return tier && tier !== ORDINARY_SOFA_TIER ? { ...rest, sofaPriceTier: tier } : rest;
}

export type SofaOrderLine = { item_code: string; variants: Variants | null };

/** A stored sofa's modules where they stand: a split build has one per line, a
 *  whole-build line lists its `cells`, and a module keyed on its own is one. */
export function sofaCellsOfLines(lines: readonly SofaOrderLine[]): Cell[] {
  const whole = lines[0]?.variants?.cells;
  if (lines.length === 1 && Array.isArray(whole)) return whole as Cell[];
  const at = (v: unknown): number => (typeof v === 'number' ? v : Number.NaN);
  return lines
    .map((l) => ({ l, order: Number(l.variants?.cellIndex ?? 0) }))
    .sort((a, b) => a.order - b.order)
    .map(({ l }, i) => ({
      id: `line-${i}`,
      moduleId: normalizeCompartmentCode(splitSofaCode(l.item_code).sizeCode),
      x: at(l.variants?.x),
      y: at(l.variants?.y),
      rot: (typeof l.variants?.rot === 'number' ? l.variants.rot : 0) as Rot,
    }));
}

export type SofaFabricChange =
  | { ok: true; deltaSen: number; soldAt: SofaPriceTier }
  | { ok: false; error: string; reason: string };

/** What a new fabric does to the price of a sofa already on an order (2990 owner
 *  2026-12-25): nothing between fabrics of one tier, else the difference between
 *  the two tiers' prices for the same build. A PWP reward moves between its PWP
 *  prices. A set sold with its accessories included can only move to a fabric the
 *  set is priced in, because those accessories are on the order at RM 0. */
export async function sofaFabricChange(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST client, same as every SCM loader
  sb: any,
  c: CompanyScopeCtx,
  sofa: { baseModel: string | null; lines: readonly SofaOrderLine[]; before: Variants; after: Variants },
): Promise<SofaFabricChange> {
  const tiers = await loadSofaFabricTiers(sb, c);
  const from = sofaTierOfLine(tiers, sofa.before);
  const to = sofaTierOfLine(tiers, sofa.after);
  const soldAt = soldSofaTier(sofa.before);
  if (!from || !to || from === to || !sofa.baseModel) return { ok: true, deltaSen: 0, soldAt };

  const depth = String(sofa.after.depth ?? sofa.after.seatHeight ?? '24');
  const [prices, allCombos, voucherComboIds] = await Promise.all([
    loadModelSofaModulePrices(sb, sofa.baseModel, depth, activeCompanyId(c)),
    loadSellingSofaCombos(sb, c),
    loadVoucherComboIds(sb, c, sofa.before),
  ]);
  if (!prices) return { ok: true, deltaSen: 0, soldAt };
  const combos = allCombos
    .filter((combo) => combo.baseModel === sofa.baseModel)
    .map((combo) => (voucherComboIds.has(combo.id) ? comboAtPwpPrices(combo) : combo));

  const isSet = Boolean(sofa.before.sofaAccessoryGroupKey);
  const cells = sofaCellsOfLines(sofa.lines).map((cell) => (isSet ? { ...cell, id: 'set' } : cell));
  const pieces = isSet && Array.isArray(sofa.before.sofaAccessories)
    ? (sofa.before.sofaAccessories as Array<{ id?: unknown; modelId?: unknown }>)
      .map((p) => ({ id: String(p.id ?? ''), modelId: String(p.modelId ?? ''), cellId: 'set', priceSen: 0 }))
    : [];
  const priceAt = (tier: SofaPriceTier) => computeSofaSellingAtTier(cells, depth, prices, combos, tier, pieces);
  const change = sofaFabricTierChange({ soldAt, from, to, priceAt });
  if (isSet && !priceAt(to).groups.some((g) => (g.comboMatchedAccessoryIds ?? []).length > 0)) {
    return {
      ok: false,
      error: 'sofa_set_not_priced_in_fabric',
      reason: 'This sofa was sold as a set with its accessories, and the set has no price for this fabric. Set one in Combo Pricing first, or rebuild the order.',
    };
  }
  return { ok: true, ...change };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST client, same as every SCM loader
async function loadVoucherComboIds(sb: any, c: CompanyScopeCtx, variants: Variants): Promise<Set<string>> {
  const code = variants.pwp === true ? String(variants.pwpCode ?? '').trim() : '';
  if (!code) return new Set();
  const { data, error } = await scopeToCompany(sb.from('pwp_codes').select('reward_combo_ids').eq('code', code), c).maybeSingle();
  if (error) throw new Error(`pwp_codes read failed: ${error.message}`);
  return new Set((data as { reward_combo_ids?: string[] | null } | null)?.reward_combo_ids ?? []);
}

/** A build's new unit prices, line by line, when the whole build moves by
 *  `deltaSen`: spread over its modules as they are priced now, so a reduction
 *  bigger than one module's own price is not lost on it. */
export function spreadOverBuild(unitPricesSen: readonly number[], deltaSen: number): number[] {
  const now = unitPricesSen.reduce((sum, u) => sum + u, 0);
  return distributeProportionally(Math.max(0, now + deltaSen), [...unitPricesSen]);
}
