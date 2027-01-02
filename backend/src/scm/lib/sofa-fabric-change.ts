import {
  ORDINARY_SOFA_TIER,
  SOFA_PRICE_TIERS,
  bedframePriceAt,
  comboAtPwpPrices,
  computeSofaSellingAtTier,
  distributeProportionally,
  fabricTierChange,
  sofaBuildDepth,
  normalizeCompartmentCode,
  splitSofaCode,
  type Cell,
  type PosTierPrices,
  type Rot,
  type SofaPriceResult,
  type SofaPriceTier,
} from '../shared';
import { activeCompanyId, scopeToCompany, type CompanyScopeCtx } from './companyScope';
import { loadModelSofaModulePrices } from './mfg-pricing-recompute';
import { notPriced, type NotPricedRefusal } from './not-priced';
import { loadSellingSofaCombos } from './pos-sofa-combos';
import { canonJson } from './so-line-allocation-inputs';
import { loadFabricPriceLevels, priceLevelOfLine, type PricedByFabric } from './sofa-fabric-tiers';

type Variants = Record<string, unknown>;

const SOLD_AT: Readonly<Record<PricedByFabric, string>> = { SOFA: 'sofaPriceTier', BEDFRAME: 'bedframePriceTier' };
const soldAtKey = (category: string | null | undefined): string | undefined => SOLD_AT[String(category ?? '').toUpperCase() as PricedByFabric];

/** The level a stored line was sold at. One sold at the ordinary Price 2 does not say,
 *  nor does a sofa from before the usual prices moved there from Price 1 (2990 owner
 *  2026-12-25). `category`: the line's item group or its product's category. */
export function soldTier(category: string | null | undefined, variants: Variants | null | undefined): SofaPriceTier {
  const key = soldAtKey(category);
  return SOFA_PRICE_TIERS.find((t) => key !== undefined && t === variants?.[key]) ?? ORDINARY_SOFA_TIER;
}

/** A line's variants with the level it is sold at, which a later change of fabric is
 *  priced from. `tier` null = it was not priced by fabric. Whatever the client says
 *  about it is dropped. */
export function withSoldTier(category: string | null | undefined, variants: Variants | null | undefined, tier: SofaPriceTier | null): Variants {
  const { sofaPriceTier: _sofa, bedframePriceTier: _bedframe, ...rest } = variants ?? {};
  const key = soldAtKey(category);
  return key && tier && tier !== ORDINARY_SOFA_TIER ? { ...rest, [key]: tier } : rest;
}

export type SofaOrderLine = { item_code: string; variants: Variants | null };

/** Whether an edit leaves alone what a line's level and price come from: its SKU, its
 *  fabric, and a sofa's seat size and pieces. A quantity, a date or a remark does. */
export function sameGoods(before: SofaOrderLine, after: SofaOrderLine): boolean {
  const text = (v: unknown): string => String(v ?? '').trim();
  const goods = ({ item_code, variants: v }: SofaOrderLine): string =>
    canonJson([text(item_code), text(v?.fabricCode), text(v?.fabricId), text(v?.depth ?? v?.seatHeight), v?.cells]);
  return goods(before) === goods(after);
}

/** A stored sofa's modules where they stand: a split build has one per line, a
 *  whole-build line lists its `cells`, and a module keyed on its own is one. */
export function sofaCellsOfLines(lines: readonly SofaOrderLine[]): Cell[] {
  const whole = lines[0]?.variants?.cells;
  if (lines.length === 1 && Array.isArray(whole)) return whole as Cell[];
  const at = (v: unknown): number => (typeof v === 'number' ? v : Number.NaN);
  const sizeOf = (l: SofaOrderLine): string => String(l.variants?.depth ?? l.variants?.seatHeight ?? '');
  // A sofa of several seat sizes has its own on each row (2990 owner 2026-12-31).
  const mixed = new Set(lines.map(sizeOf)).size > 1;
  return lines
    .map((l) => ({ l, order: Number(l.variants?.cellIndex ?? 0) }))
    .sort((a, b) => a.order - b.order)
    .map(({ l }, i) => ({
      id: `line-${i}`,
      moduleId: normalizeCompartmentCode(splitSofaCode(l.item_code).sizeCode),
      x: at(l.variants?.x),
      y: at(l.variants?.y),
      rot: (typeof l.variants?.rot === 'number' ? l.variants.rot : 0) as Rot,
      ...(mixed && sizeOf(l) ? { depth: sizeOf(l) } : {}),
    }));
}

export type LineFabricChange =
  | { ok: true; deltaSen: number; soldAt: SofaPriceTier }
  | { ok: false; refusal: NotPricedRefusal | { error: string; reason: string } };

/** What a new fabric does to the price of a sofa already on an order (2990 owner
 *  2026-12-25): nothing between fabrics of one level, else the difference between
 *  the two levels' prices for the same build. A PWP reward moves between its PWP
 *  prices. A level with no price for it cannot be moved to, nor worked out from
 *  (2990 owner 2026-12-27). A set sold with its accessories included is priced as
 *  that set at both, because those accessories are on the order at RM 0. */
export async function sofaFabricChange(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST client, same as every SCM loader
  sb: any,
  c: CompanyScopeCtx,
  sofa: { baseModel: string | null; lines: readonly SofaOrderLine[]; before: Variants; after: Variants },
): Promise<LineFabricChange> {
  const levels = await loadFabricPriceLevels(sb, c);
  const from = priceLevelOfLine(levels, 'SOFA', sofa.before);
  const to = priceLevelOfLine(levels, 'SOFA', sofa.after);
  const soldAt = soldTier('SOFA', sofa.before);
  if (!from || !to || from === to || !sofa.baseModel) return { ok: true, deltaSen: 0, soldAt };

  const depth = sofaBuildDepth(sofa.after, String(sofa.after.depth ?? sofa.after.seatHeight ?? '24'));
  const [prices, allCombos, voucherComboIds] = await Promise.all([
    loadModelSofaModulePrices(sb, sofa.baseModel, depth, activeCompanyId(c)),
    loadSellingSofaCombos(sb, c),
    loadVoucherComboIds(sb, c, sofa.before),
  ]);
  if (!prices) throw new Error(`sofa module prices of ${sofa.baseModel} could not be read`);
  const combos = allCombos
    .filter((combo) => combo.baseModel === sofa.baseModel)
    .map((combo) => (voucherComboIds.has(combo.id) ? comboAtPwpPrices(combo) : combo));

  const isSet = Boolean(sofa.before.sofaAccessoryGroupKey);
  const cells = sofaCellsOfLines(sofa.lines).map((cell, i) => ({ ...cell, id: isSet ? 'set' : cell.id ?? `cell-${i}` }));
  const pieces = isSet && Array.isArray(sofa.before.sofaAccessories)
    ? (sofa.before.sofaAccessories as Array<{ id?: unknown; modelId?: unknown }>)
      .map((p) => ({ id: String(p.id ?? ''), modelId: String(p.modelId ?? ''), cellId: 'set', priceSen: 0 }))
    : [];
  const priceAt = (tier: SofaPriceTier): SofaPriceResult => {
    const price = computeSofaSellingAtTier(cells, depth, prices, combos, tier, pieces);
    const whole = !isSet || price.groups.some((g) => (g.comboMatchedAccessoryIds ?? []).length > 0);
    return whole ? price : { ...price, unpricedCellIds: ['set'] };
  };
  const change = fabricTierChange({ soldAt, from, to, priceAt });
  if (!change.unpriced) return { ok: true, ...change };
  if (isSet) {
    return {
      ok: false,
      refusal: {
        error: 'sofa_set_not_priced_in_fabric',
        reason: change.unpriced.tier === to
          ? 'This sofa was sold as a set with its accessories, and the set has no price for this fabric. Set one in Combo Pricing first, or rebuild the order.'
          : 'This sofa was sold as a set with its accessories, and the set no longer has the price it was sold at, so what this fabric changes cannot be worked out. Set that price in Combo Pricing first, or rebuild the order.',
      },
    };
  }
  const bare = new Set(change.unpriced.cellIds);
  return {
    ok: false,
    refusal: notPriced({
      itemCode: String(sofa.lines[0]?.item_code ?? ''), what: 'sofa', tier: change.unpriced.tier, seatHeight: depth, pwp: false, wasSoldAtTier: change.unpriced.tier !== to,
      modules: [...new Set(cells.filter((cell) => bare.has(cell.id)).map((cell) => cell.moduleId))],
    }),
  };
}

/** The same for a bedframe (2990 owner 2026-12-27): its size's price at each level, the
 *  PWP one when a voucher paid for it. A free promo reward stays free in any fabric. */
export async function bedframeFabricChange(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST client, same as every SCM loader
  sb: any,
  c: CompanyScopeCtx,
  bedframe: {
    itemCode: string;
    product: { sell_price_sen?: number | null; pwp_price_sen?: number | null; pos_tier_prices?: PosTierPrices | null } | null;
    before: Variants;
    after: Variants;
  },
): Promise<LineFabricChange> {
  const levels = await loadFabricPriceLevels(sb, c);
  const from = priceLevelOfLine(levels, 'BEDFRAME', bedframe.before);
  const to = priceLevelOfLine(levels, 'BEDFRAME', bedframe.after);
  const soldAt = soldTier('BEDFRAME', bedframe.before);
  if (!from || !to || from === to || !bedframe.product) return { ok: true, deltaSen: 0, soldAt };
  const isReward = bedframe.before.pwp === true;
  if (isReward && bedframePriceAt(bedframe.product, soldAt).pwpSen === 0 && await isPromoReward(sb, c, bedframe.before)) {
    return { ok: true, deltaSen: 0, soldAt: to };
  }
  const change = fabricTierChange({
    soldAt, from, to,
    priceAt: (tier) => {
      const at = bedframePriceAt(bedframe.product, tier);
      return { total: isReward ? at.pwpSen : at.sellSen, unpricedCellIds: [] };
    },
  });
  if (!change.unpriced) return { ok: true, ...change };
  return {
    ok: false,
    refusal: notPriced({
      itemCode: bedframe.itemCode, what: 'bedframe', tier: change.unpriced.tier, seatHeight: null, modules: [], pwp: isReward, wasSoldAtTier: change.unpriced.tier !== to,
    }),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST client, same as every SCM loader
async function isPromoReward(sb: any, c: CompanyScopeCtx, variants: Variants): Promise<boolean> {
  const code = String(variants.pwpCode ?? '').trim();
  if (!code) return false;
  const { data, error } = await scopeToCompany(sb.from('pwp_codes').select('type').eq('code', code), c).maybeSingle();
  if (error) throw new Error(`pwp_codes read failed: ${error.message}`);
  return (data as { type?: string | null } | null)?.type === 'promo';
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
