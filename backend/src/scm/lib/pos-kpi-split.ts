
import { firingFlags, unitKpiExcludedSen, type ItemKpiFlag, type KpiUnit } from '../shared/hr-commission';

/** Σ the item-KPI-excluded amount across every unit of every listed order.
 *
 *  A doc with no units contributes 0 — that is the ordinary case (nothing on
 *  the order is flagged), not an error. Unknown doc numbers are simply absent
 *  from the map and likewise contribute nothing. */
export const kpiSenForDocs = (
  docNos: readonly string[],
  unitsByDoc: ReadonlyMap<string, KpiUnit[]>,
  flags: readonly ItemKpiFlag[],
): number =>
  docNos.reduce(
    (sum, doc) =>
      sum
      + (unitsByDoc.get(doc) ?? []).reduce(
        (u, unit) => u + unitKpiExcludedSen(unit, flags as ItemKpiFlag[]),
        0,
      ),
    0,
  );

/** One of 2990's KPI rules, as `GET /commission/item-kpi/tile` sends it
 *  (2990-0075). No amount: the tile shows revenue, not the bonus. A rule fires
 *  on any of its `refs` (a fabric series has several). `countsAsRevenue` = earn
 *  both: nothing leaves goods. `effectiveFrom` (YYYY-MM-DD) = applies to an SO
 *  dated on or after it; null = always. */
export interface PosKpiRule {
  flagType: ItemKpiFlag['flagType'];
  refs: string[];
  countsAsRevenue: boolean;
  effectiveFrom: string | null;
}

type PosFlag = ItemKpiFlag & { countsAsRevenue: boolean };

/** One flag per ref, so Houzs's matching (one ref a flag) sees a series rule. */
export const posRuleFlags = (rules: readonly PosKpiRule[]): PosFlag[] =>
  rules.flatMap((r) => r.refs.map((ref) => ({
    flagType: r.flagType, ref, bonusSen: 0, countsAsRevenue: r.countsAsRevenue,
  })));

/** What 2990's POS Commission takes out of goods for one unit (its v4
 *  `unitKpiExcludedCenti`): product beats category, a countsAsRevenue rule takes
 *  nothing, product / category take the whole unit, fabric its tier add-on on a
 *  sofa only (2990's owner 2026-12-15: a fabric rule pays on sofas only),
 *  special the price of its own add-on only (the line's add-on sum when the
 *  unit has no price map). Capped at the unit total. */
export const posUnitKpiExcludedSen = (u: KpiUnit, flags: PosFlag[]): number => {
  let excluded = 0;
  let wholeUnit = false;
  for (const f of firingFlags(u, flags) as PosFlag[]) {
    if (f.countsAsRevenue) continue;
    if (f.flagType === 'product' || f.flagType === 'category') wholeUnit = true;
    else if (f.flagType === 'fabric') excluded += u.category === 'SOFA' ? u.qty * u.fabricAddonUnitSen : 0;
    else excluded += u.qty * (u.specialPriceUnitSen ? (u.specialPriceUnitSen[f.ref] ?? 0) : u.specialSurchargeUnitSen);
  }
  if (wholeUnit) return Math.max(0, u.lineTotalSen);
  return Math.min(Math.max(0, excluded), Math.max(0, u.lineTotalSen));
};

/** kpiSenForDocs with 2990's rules: each SO gets only the rules in force on its
 *  own date. */
export const posKpiSenForDocs = (
  docNos: readonly string[],
  unitsByDoc: ReadonlyMap<string, KpiUnit[]>,
  rules: readonly PosKpiRule[],
  soDateByDoc: ReadonlyMap<string, string | null>,
): number =>
  docNos.reduce((sum, doc) => {
    const soDate = soDateByDoc.get(doc)?.slice(0, 10) ?? null;
    const flags = posRuleFlags(rules.filter((r) => !r.effectiveFrom || (!!soDate && soDate >= r.effectiveFrom)));
    return sum + (unitsByDoc.get(doc) ?? []).reduce((u, unit) => u + posUnitKpiExcludedSen(unit, flags), 0);
  }, 0);

/** Sen to take off an order's goods, by SO number. */
export type DeliveryFeesOwed = ReadonlyMap<string, number>;

/** What the delivery fees not collected take off these orders' goods: never more
 *  than an order's own goods, as in 2990's Commission (`deliveryFeeTaken`). The
 *  total stays, so the amount reads as service revenue. */
export const deliveryFeeSenForDocs = (
  docs: ReadonlyArray<{ doc_no: string; goods_sen: number | string | null }>,
  owed: DeliveryFeesOwed,
): number =>
  docs.reduce((sum, d) => sum + Math.min(owed.get(d.doc_no) ?? 0, Math.max(0, Number(d.goods_sen) || 0)), 0);

export interface ScopeRevenueSen {
  totalSen: number;
  goodsSen: number;
  kpiSen: number;
}

export interface ScopeRevenueMyr {
  total: number;
  products: number;
  service: number;
  kpi: number;
}

const toMyr = (sen: number): number => Math.round(Number(sen) / 100);

/** The three tile rows, in whole MYR.
 *
 *  Every branch is clamped at 0, and KPI is additionally clamped to `goodsSen`:
 *  the KPI portion is carved OUT of goods, so a flag mis-set larger than the
 *  order's own goods must never drive Products negative or make the rows sum
 *  past the headline total. A negative input (a credit-note-shaped order) reads
 *  as 0 for the same reason — these tiles are a month's sales pipeline, not a
 *  ledger. */
export const splitScopeRevenue = (r: ScopeRevenueSen): ScopeRevenueMyr => {
  const total = Math.max(0, Number(r.totalSen) || 0);
  const goods = Math.max(0, Number(r.goodsSen) || 0);
  const kpi = Math.min(Math.max(0, Number(r.kpiSen) || 0), goods);
  return {
    total: toMyr(total),
    products: toMyr(Math.max(0, goods - kpi)),
    service: toMyr(Math.max(0, total - goods)),
    kpi: toMyr(kpi),
  };
};
