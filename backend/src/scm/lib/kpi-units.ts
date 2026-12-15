
import { type ItemKpiFlag, type KpiUnit } from '../shared/hr-commission';
import {
  fabricTierAddon,
  type FabricAddonCategory,
  type FabricTier,
  type FabricTierModelOverride,
} from '../shared/fabric-tier-addon';
import { resolveFabricTierOverride } from '../shared/fabric-tier-override-resolve';
import { splitSofaCode } from '../shared';
import {
  loadCompartmentFabricTierOverrides,
  loadFabricSellingTiersByIds,
  loadFabricTierAddonConfig,
  loadModelFabricTierOverrides,
  loadProductsByCodes,
  loadSpecialAddons,
} from './mfg-pricing-recompute';
import { buildCompartmentsFromModuleLines } from './compartments-from-module-lines';
import { buildSpecialsPoolFromAddons, type SpecialAddonDef } from '../shared/mfg-pricing';
import { chunkIn, paginateAll } from './paginate-all';

const chunk = <T>(arr: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

export interface KpiUnitsResult {
  flags: ItemKpiFlag[];
  flagLabel: Map<string, string>;
  unitsByDoc: Map<string, KpiUnit[]>;
}

const EMPTY: KpiUnitsResult = { flags: [], flagLabel: new Map(), unitsByDoc: new Map() };

type LineRow = {
  doc_no: string; item_code: string; qty: number; total_sen: number;
  special_order_price_sen: number; item_group: string | null; variants: Record<string, unknown> | null;
};
type ProductLite = { category?: string | null; model_id?: string | null };
type TierLite = { sofaTier: FabricTier | null; bedframeTier: FabricTier | null };

const norm = (v: unknown) => String(v ?? '').trim();
const fabricIdOf = (variants: Record<string, unknown> | null): string | null => norm((variants ?? {}).fabricId) || null;

const WHOLE_SOFA = /^\d+(S|FT)(\(|$)/i;

const unitKeyOf = (l: LineRow, index: number): string => {
  const buildKey = norm((l.variants ?? {}).buildKey);
  if (buildKey) return `build:${buildKey}`;
  const { baseModel, sizeCode } = splitSofaCode(norm(l.item_code));
  const isPiece = norm(l.item_group).toLowerCase() === 'sofa' && !!sizeCode && !WHOLE_SOFA.test(sizeCode);
  return isPiece ? `pieces:${baseModel.toUpperCase()}:${fabricIdOf(l.variants) ?? ''}` : `line:${index}`;
};

const unitQtyOf = (group: LineRow[]): number => {
  const qty = (l: LineRow) => Number(l.qty) || 0;
  const isBuild = !!norm((group[0]?.variants ?? {}).buildKey);
  if (isBuild) return Math.max(0, ...group.map(qty));
  const qtyByPiece = new Map<string, number>();
  for (const l of group) qtyByPiece.set(norm(l.item_code), (qtyByPiece.get(norm(l.item_code)) ?? 0) + qty(l));
  const scarcestPiece = Math.min(...qtyByPiece.values());
  return Math.max(0, scarcestPiece);
};

/**
 * Resolve every SO's item-KPI units for ONE company. Returns the active flags +
 * a per-doc unit map; callers roll the units up however they need (bonus,
 * exclusion, detail).
 *
 * A unit is one purchased item, read by the rule of 2990's commission page
 * (`unitKeyOf` in frontend/src/vendor/pos2990/lib/commission-kpi-units.ts), so
 * the My orders cards and the payout take the same amount out of goods: a POS
 * build by its buildKey, and the loose pieces of a sofa keyed in the ERP as one
 * sofa per model and fabric, as many sofas as the scarcest piece.
 *
 * Caveat (inherited from 2990, unchanged): the fabric-tier Δ is reproduced with
 * the CURRENT fabric-tier config — exact unless a tier price changes between
 * sale and payout (stable in practice).
 *
 * `given`: use these flags instead of reading scm.hr_item_kpi — the POS My
 * orders tile passes 2990's own rules for company 2 (2990-0075). With `given`,
 * each unit also carries the price of each of its add-ons
 * (`specialPriceUnitSen`), so a special rule can take off only its own add-on.
 */
export async function loadKpiUnitsByDoc(
  sb: any,
  docNos: string[],
  companyId: number,
  given?: ItemKpiFlag[],
): Promise<KpiUnitsResult> {
  const docs = [...new Set(docNos.map((d) => (d ?? '').trim()).filter(Boolean))];
  if (docs.length === 0) return EMPTY;
  if (given) return buildUnits(sb, docs, companyId, given, new Map(), true);

  const flagsRes = await paginateAll<{ flag_type: string; ref: string; label: string | null; bonus_sen: number }>(
    (from, to) => sb
      .from('hr_item_kpi')
      .select('flag_type, ref, label, bonus_sen')
      .eq('active', true)
      .eq('company_id', companyId)
      .order('id')
      .range(from, to),
  );
  if (flagsRes.error) throw new Error(`kpi_flags_failed: ${flagsRes.error.message}`);
  const flagRows = flagsRes.data ?? [];
  const flags: ItemKpiFlag[] = flagRows.map((f: any) => ({ flagType: f.flag_type, ref: f.ref, bonusSen: f.bonus_sen }));
  if (flags.length === 0) return EMPTY;
  const flagLabel = new Map<string, string>(
    flagRows.map((f: any) => [`${f.flag_type}:${f.ref}`, (f.label as string) ?? f.ref]),
  );
  return buildUnits(sb, docs, companyId, flags, flagLabel, false);
}

async function buildUnits(
  sb: Parameters<typeof loadKpiUnitsByDoc>[0],
  docs: string[],
  companyId: number,
  flags: ItemKpiFlag[],
  flagLabel: Map<string, string>,
  priceSpecials: boolean,
): Promise<KpiUnitsResult> {
  if (flags.length === 0) return EMPTY;
  const hasFabricFlag = flags.some((f) => f.flagType === 'fabric');
  const hasCategoryFlag = flags.some((f) => f.flagType === 'category');

  const lineRes = await chunkIn<LineRow>(
    docs,
    (batch, from, to) => sb
      .from('mfg_sales_order_items')
      .select('doc_no, item_code, qty, total_sen, special_order_price_sen, item_group, variants')
      .eq('cancelled', false)
      .eq('company_id', companyId)
      .in('doc_no', batch)
      .order('id')
      .range(from, to),
  );
  if (lineRes.error) throw new Error(`kpi_lines_failed: ${lineRes.error.message}`);
  const lines: LineRow[] = lineRes.data;

  const specialsOf = (variants: Record<string, unknown> | null): string[] => {
    const arr = (variants ?? {}).specials;
    return Array.isArray(arr)
      ? arr.map((s) => norm(typeof s === 'string' ? s : (s as { code?: unknown })?.code)).filter(Boolean)
      : [];
  };
  const choicesOf = (variants: Record<string, unknown> | null): Record<string, string[]> => {
    const c = (variants ?? {}).specialChoices;
    return c && typeof c === 'object' && !Array.isArray(c) ? (c as Record<string, string[]>) : {};
  };
  const pricesSpecials = priceSpecials && flags.some((f) => f.flagType === 'special')
    && lines.some((l) => specialsOf(l.variants).length > 0);

  const fabricFlagRefs = new Set(flags.filter((f) => f.flagType === 'fabric').map((f) => f.ref));
  const fabricFlaggedLines = lines.filter((l) => {
    const fid = fabricIdOf(l.variants);
    return !!fid && fabricFlagRefs.has(fid);
  });
  const uniqNonEmpty = (xs: string[]) => [...new Set(xs.map((x) => (x ?? '').trim()).filter(Boolean))];
  const productByCode = new Map<string, ProductLite>();
  const tiersByFabricId = new Map<string, TierLite>();
  const addonConfig = hasFabricFlag ? await loadFabricTierAddonConfig(sb, companyId) : null;
  const modelOverrides = hasFabricFlag ? await loadModelFabricTierOverrides(sb) : new Map<string, FabricTierModelOverride>();
  const compartmentOverrides = hasFabricFlag ? await loadCompartmentFabricTierOverrides(sb) : new Map<string, FabricTierModelOverride>();
  if (hasCategoryFlag) {
    for (const b of chunk(uniqNonEmpty(lines.map((l) => l.item_code)), 200))
      for (const [k, v] of await loadProductsByCodes(sb, b, companyId)) productByCode.set(k, v as ProductLite);
  }
  if (hasFabricFlag) {
    for (const b of chunk(uniqNonEmpty(fabricFlaggedLines.map((l) => l.item_code)), 200))
      for (const [k, v] of await loadProductsByCodes(sb, b, companyId)) productByCode.set(k, v as ProductLite);
    for (const b of chunk(uniqNonEmpty(fabricFlaggedLines.map((l) => fabricIdOf(l.variants) ?? '')), 200))
      for (const [k, v] of await loadFabricSellingTiersByIds(sb, b)) tiersByFabricId.set(k, v);
  }
  const specialDefs: SpecialAddonDef[] = pricesSpecials ? await loadSpecialAddons(sb, companyId) : [];
  const groups = new Map<string, LineRow[]>();
  lines.forEach((l, i) => {
    const key = `${l.doc_no}::${unitKeyOf(l, i)}`;
    const group = groups.get(key);
    if (group) group.push(l); else groups.set(key, [l]);
  });

  const fabricAddonUnitSenOf = (l: LineRow, compartments: string[]): number => {
    if (!hasFabricFlag || !addonConfig) return 0;
    const fid = fabricIdOf(l.variants);
    if (!fid || !fabricFlagRefs.has(fid)) return 0;
    const product = productByCode.get(norm(l.item_code));
    let cat = norm(product?.category).toUpperCase();
    if (cat !== 'SOFA' && cat !== 'BEDFRAME') {
      const g = norm(l.item_group).toLowerCase();
      cat = g.includes('sofa') ? 'SOFA' : g.includes('bedframe') ? 'BEDFRAME' : '';
    }
    if (cat !== 'SOFA' && cat !== 'BEDFRAME') return 0;
    const category: FabricAddonCategory = cat;
    const tiers = tiersByFabricId.get(fid);
    const tier = category === 'SOFA' ? tiers?.sofaTier : tiers?.bedframeTier;
    const baseOverride = product?.model_id ? (modelOverrides.get(product.model_id) ?? null) : null;
    const override = resolveFabricTierOverride(category === 'SOFA' ? compartments : [], baseOverride, compartmentOverrides);
    return fabricTierAddon(category, tier ?? null, addonConfig, override) * 100;
  };

  const categoryOf = (l: LineRow): string | null => {
    const cat = norm(productByCode.get(norm(l.item_code))?.category).toUpperCase();
    return cat || null;
  };

  const unitsByDoc = new Map<string, KpiUnit[]>();
  for (const group of groups.values()) {
    const docNo = group[0]!.doc_no;
    const compartments = buildCompartmentsFromModuleLines(
      group.map((l) => ({ item_code: norm(l.item_code), buildKey: null })),
    );
    const unit: KpiUnit = {
      itemCodes: [...new Set(group.map((l) => norm(l.item_code)))],
      qty: unitQtyOf(group),
      category: group.map(categoryOf).find((c) => c != null) ?? null,
      fabricId: group.map((l) => fabricIdOf(l.variants)).find((f) => f != null) ?? null,
      specialCodes: [...new Set(group.flatMap((l) => specialsOf(l.variants)))],
      lineTotalSen: group.reduce((sum, l) => sum + (Number(l.total_sen) || 0), 0),
      fabricAddonUnitSen: Math.max(0, ...group.map((l) => fabricAddonUnitSenOf(l, compartments))),
      specialSurchargeUnitSen: Math.max(0, ...group.map((l) => Number(l.special_order_price_sen) || 0)),
    };
    if (pricesSpecials && unit.specialCodes.length > 0) {
      const choices = Object.assign({}, ...group.map((l) => choicesOf(l.variants))) as Record<string, string[]>;
      unit.specialPriceUnitSen = Object.fromEntries(
        buildSpecialsPoolFromAddons(specialDefs, unit.specialCodes, choices, compartments)
          .map((p) => [p.value, p.sellingPriceSen ?? 0]),
      );
    }
    const units = unitsByDoc.get(docNo);
    if (units) units.push(unit); else unitsByDoc.set(docNo, [unit]);
  }

  return { flags, flagLabel, unitsByDoc };
}
