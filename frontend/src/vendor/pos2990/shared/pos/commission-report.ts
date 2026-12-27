// ----------------------------------------------------------------------------
// One commission period, worked out from what 2990 (the scheme) and Houzs (the orders) say.
//
// Pure: no network, no React. The POS loads the inputs in its lib/commission-engine.ts, the AI
// Connector (owner 2026-12-25) in apps/api/src/lib/ai/commission.ts, and both get their figures
// here, so that there is one calculation of a payout. The ARITHMETIC of a rate is
// ../hr-commission.ts.
//
// ── MISSING DATA IS AN ERROR, NOT A ZERO ────────────────────────────────────
// RM 0 is a legitimate commission (sold nothing); it must never also be how this module says
// "I could not read the rates". Whoever loads the inputs stops when one could not be read
// (shortRead); what changes a payout without stopping it is said in `warnings`.
// ----------------------------------------------------------------------------

import { fabricTierAddon, type FabricTierModelOverride } from '@2990s/shared/fabric-tier-addon';
import {
  EXCLUDED_EARN_GROUP_BONUS, computeChainCommission, computeShowroomGroup, groupGoodsCenti, kpiFlagKey, showroomTargetCenti,
  type CommissionConfig, type CommissionRow, type HrFlagType, type ItemKpiFlag,
} from '../hr-commission';
import {
  carriedBaselines, carriedByStaff, carriedChanges, type CarriedChange, type CarriedTotals, type OrderBaseline,
} from '../hr-commission-carry';
import { resolveFabricTierOverride } from '@2990s/shared';
import { buildSpecialsPoolFromAddons } from '@2990s/shared/mfg-pricing';
import {
  addCarriedUnits, addOrderUnits, flagsInForce, negativeTallies, orderFigures, settleKpiTallies,
  type CommissionKpiDetail, type CommissionLine, type KpiTallies, type UnitContext,
} from './commission-kpi-units';
import { buildOrderRows, type CommissionOrderRow, type OrderRowInput } from './commission-order-rows';
import { LINES_CHUNK, chunkDocNos, type CommissionOrder, type CommissionRevenue } from './commission-orders';
import type { CommissionConfigWire, CommissionKpiItem, CommissionOverrideLevel, CommissionProfile, HrOverrideMode, KpiOrderCredit, LockedState } from './commission-wire';
import { describeKpiRule, type KpiTargetOptions } from './kpi-rule-targets';
import { upgradePricesOn, type DatedUpgradePrices } from './upgrade-price-days';

/* ── what a report says ────────────────────────────────────────────────────── */

/** One KPI rule's contribution to a person's pay, and the orders it came from —
 *  built by settleKpiTallies (commission-kpi-units.ts, pure and tested). */
export type { CommissionKpiDetail };

export interface CommissionReportRow extends CommissionRow {
  staffName: string;
  kpiDetail: CommissionKpiDetail[];
  /** v5 — false = this person's sales are not in the group total. */
  countsTowardGroup: boolean;
  /** v5 — changes to locked periods' orders paid in this period; null = none. */
  carried: CarriedTotals | null;
  /** The orders behind the figures, one row each; they add up to this line. */
  orders: CommissionOrderRow[];
}

export interface CommissionReportShowroom {
  showroomId: string;
  showroomName: string;
  /** The GROUP total: the members who count toward it (v5). */
  showroomGoodsCenti: number;
  /** v5 — the target this showroom is judged on: its own, else the scheme's. */
  targetCenti: number;
  showroomKpiHit: boolean;
  rows: CommissionReportRow[];
}

/** v5 — later changes to locked periods' orders, paid in this period. */
export interface CommissionCarry {
  /** The day after the latest lock: the first day of the period that pays them. */
  landsOn: string;
  changes: CarriedChange[];
}

export interface CommissionReport {
  from: string;
  to: string;
  config: CommissionConfig & { overrideMode: HrOverrideMode };
  showrooms: CommissionReportShowroom[];
  /** Non-empty when something could not be read. Each entry is a sentence for a
   *  human, not an error code. */
  warnings: string[];
  /** Total payout across every showroom — what a period close freezes. */
  totalCenti: number;
  /** v5 — null unless this is the period the changes land in. */
  carry: CommissionCarry | null;
  /** v5 — what a lock of this period records, per order: this period's own
   *  orders, and the older ones whose change it pays. */
  baselines: OrderBaseline[];
}

/* ── what has to be read for one ───────────────────────────────────────────── */

/** The dates whose orders are read again for changes made after their lock, or null. Only the
 *  period that starts the day after the latest lock pays them (his pick A, 2026-12-09). */
export const carryRange = (locked: LockedState | null, from: string): { from: string; to: string } | null =>
  (locked && locked.landsOn === from && locked.readFrom !== null && locked.readTo !== null
    ? { from: locked.readFrom, to: locked.readTo } : null);

/** The locked periods' orders that are not what their lock recorded.
 *
 *  An order whose goods and salesperson match its record is taken as unchanged
 *  and its lines are not re-read: re-reading every locked order on every open
 *  would be hundreds of requests a month. The cost: a swap that keeps the goods
 *  to the cent (one fabric for another at the same price) keeps the KPI units it
 *  was locked with. */
export const changedSinceLock = (
  orders: CommissionOrder[], baselineOf: ReadonlyMap<string, OrderBaseline>,
): CommissionOrder[] =>
  orders.filter((o) => {
    const b = baselineOf.get(o.docNo);
    return !b || b.staffId !== o.salespersonId || b.goodsCenti !== o.goodsCenti;
  });

/** The orders whose lines are read, in the chunks they are read in: this period's
 *  first and on their own, because the changed locked orders arrive later and must
 *  not re-cut, and so re-read, the period's chunks. */
export const lineChunksOf = (orders: CommissionOrder[], changedLocked: CommissionOrder[]): string[][] => {
  const ownDocs = new Set(orders.map((o) => o.docNo));
  return [
    ...chunkDocNos([...ownDocs], LINES_CHUNK),
    ...chunkDocNos(changedLocked.map((o) => o.docNo).filter((d) => !ownDocs.has(d)), LINES_CHUNK),
  ];
};

/** A short read stops the report, so that the period cannot be closed on it: a
 *  locked order it missed would be carried as removed and taken back. */
export const shortRead = (
  own: CommissionRevenue | null | undefined, lockedOrders: CommissionRevenue | null | undefined,
): Error | null => {
  if (own?.truncated) {
    return new Error('Not every order in this range could be read, so the figures would be incomplete. Narrow the range — a payout period is normally one month.');
  }
  if (lockedOrders?.truncated) {
    return new Error('Not every order of the locked periods could be read, so changes made after a lock cannot be worked out and nothing is paid or taken back.');
  }
  return null;
};

/** The rates a report is worked out with. */
export const reportConfig = (c: CommissionConfigWire): CommissionReport['config'] => ({
  baseBps: c.baseBps,
  personalKpiThresholdCenti: c.personalKpiThresholdCenti,
  personalKpiBonusBps: c.personalKpiBonusBps,
  showroomKpiThresholdCenti: c.showroomKpiThresholdCenti,
  showroomKpiBonusBps: c.showroomKpiBonusBps,
  overrideBaseBps: c.overrideBaseBps,
  overrideKpiBonusBps: c.overrideKpiBonusBps,
  overrideMode: c.overrideMode,
});

export interface CommissionInputs {
  from: string;
  to: string;
  config: CommissionConfigWire;
  profiles: CommissionProfile[];
  /** The KPI items that are switched on. */
  activeItems: CommissionKpiItem[];
  levels: CommissionOverrideLevel[];
  targets: ReadonlyArray<{ showroomId: string; thresholdCenti: number }>;
  /** This period's own orders. */
  orders: CommissionOrder[];
  /** Every KPI credited to a named order (0239); the period's are picked here. */
  credits: readonly KpiOrderCredit[];
  /** Set for the period that pays the changes since the latest lock (carryRange):
   *  what the locks recorded, the same orders today, and those that changed. */
  locked: { baselines: ReadonlyMap<string, OrderBaseline>; orders: CommissionOrder[]; changed: CommissionOrder[] } | null;
  /** The lines of every order in lineChunksOf. Empty when no KPI item is on: none could fire. */
  lines: ReadonlyMap<string, CommissionLine[]>;
  catalog: ReadonlyArray<{ code: string; category: string; modelId: string | null }>;
  prices: readonly DatedUpgradePrices[];
  /** What to CALL each rule (EMBRACE, not EM) and whether its refs still exist. Display
   *  only: a source that could not be read is not `ready`, and the stored label is used. */
  naming: { options: KpiTargetOptions; ready: Record<HrFlagType, boolean> };
}

/* ── the report ────────────────────────────────────────────────────────────── */

/** Compute one period. */
export function commissionReport(input: CommissionInputs): CommissionReport {
  const { from, to, config, profiles, activeItems, orders, catalog, prices, naming } = input;
  const activeFlags = activeItems.map(toFlag);
  const warnings: string[] = [];

  /* ── item-KPI pass ─────────────────────────────────────────────────────
     One context per stretch of days between two price changes. */
  const contexts = prices.map((p) => ({ from: p.from, ctx: makeUnitContext(catalog, p) }));

  const bonusByStaff = new Map<string, number>();
  const excludedByStaff = new Map<string, number>();
  /* staff -> rule -> the orders counted over the WHOLE period. A
     quantity tier (v4) is judged on that count, so nothing is paid until
     every order has been counted — see settleKpiTallies. */
  const tallies: KpiTallies = new Map();
  const detailByStaff = new Map<string, CommissionKpiDetail[]>();
  const unresolved = new Set<string>();
  const flagByKey = new Map(activeFlags.map((f) => [kpiFlagKey(f), f]));

  /* What each rule is called today — its series, not the code it was saved
     under — falling back to the stored label while the sources load. */
  const itemById = new Map(activeItems.map((k) => [k.id, k]));
  const nameOf = (k: CommissionKpiItem): string =>
    naming.ready[k.flagType] ? describeKpiRule(k, naming.options).name : (k.label || k.ref);
  const labelOfFlag = (f: ItemKpiFlag): string => {
    const k = f.id ? itemById.get(f.id) : undefined;
    return k ? nameOf(k) : f.ref;
  };

  /** One order as a lock records it, under the rules and at the upgrade prices
   *  in force on its SO date. */
  const figuresOf = (o: CommissionOrder): OrderBaseline => {
    const lines = input.lines.get(o.docNo);
    const ctx = upgradePricesOn(contexts, o.soDate ?? to)?.ctx;
    const flags = flagsInForce(activeItems, o.soDate).map(toFlag);
    if (!lines || !ctx || flags.length === 0) {
      return { docNo: o.docNo, staffId: o.salespersonId, goodsCenti: o.goodsCenti, excludedCenti: 0, kpiUnits: {} };
    }
    const { figures, unresolvedFabric } = orderFigures(o, lines, flags, ctx);
    unresolvedFabric.forEach((c) => unresolved.add(c));
    return figures;
  };

  // This period's own orders: what a lock of it records for each.
  const own = orders.map(figuresOf);
  for (const f of own) {
    if (f.excludedCenti > 0) excludedByStaff.set(f.staffId, (excludedByStaff.get(f.staffId) ?? 0) + f.excludedCenti);
    /* firingFlags inside orderFigures: a category rule suppressed by a product
       rule counts nothing, so it can neither pay nor reach a tier. */
    addOrderUnits(tallies, f.staffId, f.docNo, f.kpiUnits, flagByKey);
  }

  /* ── credited orders (0239) ────────────────────────────────────────────
     The KPI only, in the period of its credit date. Not in `own`, so a lock
     does not record it: the next period would take it back as an order that
     left. Skipped where the rule already counted the order. */
  const credits = input.credits.filter((k) =>
    k.creditedOn >= from && k.creditedOn <= to
    && !own.some((f) => f.docNo === k.docNo && f.kpiUnits[k.kpiItemId]));
  for (const k of credits) {
    if (addOrderUnits(tallies, k.staffId, k.docNo, { [k.kpiItemId]: 1 }, flagByKey) > 0) {
      warnings.push(`${k.docNo} is credited with a KPI item that is no longer active, so it is not paid here.`);
    }
  }

  /* ── v5 carry ─────────────────────────────────────────────────────────── */
  let carry: CommissionCarry | null = null;
  let carriedRecord: OrderBaseline[] = [];
  const carriedOf = new Map<string, CarriedTotals>();
  if (input.locked) {
    const { baselines: baselineOf, orders: lockedOrders, changed: changedLocked } = input.locked;
    /* Today's figures for every order of the locked periods; an unchanged one
       is its record (see changedSinceLock). */
    const changedDocs = new Set(changedLocked.map((o) => o.docNo));
    const today = new Map<string, OrderBaseline>();
    for (const o of lockedOrders) {
      today.set(o.docNo, changedDocs.has(o.docNo) ? figuresOf(o) : baselineOf.get(o.docNo) as OrderBaseline);
    }
    const changes = carriedChanges(baselineOf, today);
    carry = { landsOn: from, changes };
    carriedRecord = carriedBaselines(changes, today);
    for (const [sp, t] of carriedByStaff(changes)) carriedOf.set(sp, t);
    for (const [sp, t] of carriedOf) {
      if (t.excludedCenti !== 0) excludedByStaff.set(sp, (excludedByStaff.get(sp) ?? 0) + t.excludedCenti);
    }
    const unplaced = addCarriedUnits(tallies, changes, flagByKey);
    if (unplaced > 0) {
      warnings.push(`${unplaced} KPI item(s) changed after a lock belong to a rule that is no longer active, so they are neither paid nor taken back here.`);
    }
  }

  for (const [sp, byRule] of tallies) {
    const { bonusCenti, detail } = settleKpiTallies(byRule, labelOfFlag);
    if (bonusCenti > 0) bonusByStaff.set(sp, bonusCenti);
    detailByStaff.set(sp, detail);
  }

  if (activeFlags.length > 0) {
    /* A rule naming codes that no longer exist ANYWHERE in the catalogue or
       fabric library, which also matched nothing in the period, paid RM 0 —
       and looked exactly like a rule nobody happened to sell. That is how the
       EMBRACE rules stopped paying unnoticed when Houzs renamed KN01–KN13 to
       EM-01–EM-13 on 2026-11-13 (and moved every order line with them). */
    const stale = activeItems.filter((k) =>
      naming.ready[k.flagType]
      && describeKpiRule(k, naming.options).state === 'missing'
      && ![...tallies.values()].some((byRule) => byRule.has(k.id)));
    if (stale.length > 0) {
      const names = stale.map((k) => nameOf(k));
      warnings.push(`${stale.length === 1 ? 'A KPI item names a code' : `${stale.length} KPI items name codes`} no longer in the catalogue or fabric library, and no order in this period matched ${stale.length === 1 ? 'it' : 'them'}, so ${stale.length === 1 ? 'it' : 'they'} paid nothing: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` +${names.length - 6} more` : ''}. If the codes were renamed, add the rule again on the current series in Setup ▸ KPI items.`);
    }
  }

  if (unresolved.size > 0) {
    warnings.push(`The fabric add-on could not be resolved for ${unresolved.size} item(s), so their KPI exclusion was not applied — those salespeople may be paid slightly more than the scheme intends. Check the fabric tier settings for: ${[...unresolved].slice(0, 5).join(', ')}.`);
  }

  /* ── each person's orders, for the rows under their line ───────────────── */
  const orderInputs = new Map<string, OrderRowInput[]>();
  const addInput = (staffId: string, input: OrderRowInput) => {
    const list = orderInputs.get(staffId) ?? [];
    list.push(input);
    orderInputs.set(staffId, list);
  };
  orders.forEach((o, i) => addInput(o.salespersonId, {
    docNo: o.docNo, soDate: o.soDate, goodsCenti: o.goodsCenti,
    excludedCenti: own[i]?.excludedCenti ?? 0,
    totalCenti: o.totalCenti, goodsKnown: o.goodsKnown, carried: null, deliveryFee: o.deliveryFee,
  }));
  for (const k of credits) {
    // Listed for its KPI alone; its goods are in the period of its SO date.
    if (orders.some((o) => o.docNo === k.docNo)) continue;
    addInput(k.staffId, {
      docNo: k.docNo, soDate: null, goodsCenti: 0, excludedCenti: 0,
      totalCenti: null, goodsKnown: false, carried: null, kpiCredit: k.reason,
    });
  }
  const lockedSoDate = new Map((input.locked?.orders ?? []).map((o) => [o.docNo, o.soDate]));
  for (const ch of carry?.changes ?? []) {
    addInput(ch.staffId, {
      docNo: ch.docNo, soDate: lockedSoDate.get(ch.docNo) ?? null, goodsCenti: ch.goodsCenti,
      excludedCenti: ch.excludedCenti, totalCenti: null, goodsKnown: false, carried: ch.kind,
    });
  }

  /* ── goods per salesperson, less the exclusion ────────────────────────── */
  const goodsByStaff = new Map<string, number>();
  for (const o of orders) {
    goodsByStaff.set(o.salespersonId, (goodsByStaff.get(o.salespersonId) ?? 0) + o.goodsCenti);
  }
  for (const [sp, t] of carriedOf) {
    if (t.goodsCenti !== 0) goodsByStaff.set(sp, (goodsByStaff.get(sp) ?? 0) + t.goodsCenti);
  }
  const commissionable = new Map<string, number>();
  for (const p of profiles) {
    if (!p.active) continue;
    const net = (goodsByStaff.get(p.staffId) ?? 0) - (excludedByStaff.get(p.staffId) ?? 0);
    commissionable.set(p.staffId, Math.max(0, net));
    /* A deduction carried from a lock can exceed what this period earns. The
       period pays nothing below zero; the rest is reported, not carried on. */
    if (net < 0 && carriedOf.has(p.staffId)) {
      warnings.push(`Changes made after the last lock take ${fmtCenti(-net)} of product sales more off ${p.staffName || p.staffCode} than this period has, so that part is not deducted here.`);
    }
    for (const t of negativeTallies(tallies.get(p.staffId))) {
      warnings.push(`${p.staffName || p.staffCode}: ${-t.qty} order(s) of ${labelOfFlag(t.flag)} taken back after the last lock exceed this period's orders, so they are not deducted here.`);
    }
  }

  /* ── group by showroom and compute ────────────────────────────────────── */
  const active = profiles.filter((p) => p.active);
  const byShowroom = new Map<string, CommissionProfile[]>();
  for (const p of active) {
    const arr = byShowroom.get(p.showroomId) ?? [];
    arr.push(p);
    byShowroom.set(p.showroomId, arr);
  }

  const levels = input.levels
    .filter((l) => l.active)
    .map((l) => ({ level: l.level, rateBps: l.rateBps }));

  const { overrideMode, ...engineConfig } = reportConfig(config);
  if (overrideMode === 'chain' && levels.length === 0) {
    warnings.push('Commission is set to reporting-chain mode but no override levels are configured, so every manager earns RM 0 override. Add the levels in Setup, or switch back to showroom mode.');
  }

  const showrooms: CommissionReportShowroom[] = [...byShowroom.entries()].map(([sid, people]) => {
    const members = people.map((p) => ({
      staffId: p.staffId,
      tier: p.tier,
      personalGoodsCenti: commissionable.get(p.staffId) ?? 0,
      itemKpiCenti: bonusByStaff.get(p.staffId) ?? 0,
      countsTowardGroup: p.countsTowardGroup,
    }));
    /* Each showroom is judged on its own target (v5, 「A 每间自己设」), else the
       scheme's. The group total is the members who count toward it: the
       registered ones (algorithm A, 2026-06-14) not switched out. */
    const targetCenti = showroomTargetCenti(engineConfig, input.targets, sid);
    const roomConfig: CommissionConfig = { ...engineConfig, showroomKpiThresholdCenti: targetCenti };

    let groupGoods: number;
    let computed: CommissionRow[];
    if (overrideMode === 'chain') {
      // Chain mode needs a reporting tree, which only Houzs holds
      // (users.manager_id). Until that is bridged, every downline is empty —
      // stated as a warning below rather than paid as a confident RM 0.
      groupGoods = groupGoodsCenti(members);
      computed = computeChainCommission(roomConfig, groupGoods, levels,
        members.map((p) => ({ ...p, goodsByLevel: new Map<number, number>() })));
    } else {
      const r = computeShowroomGroup(roomConfig, members, EXCLUDED_EARN_GROUP_BONUS);
      groupGoods = r.groupGoodsCenti;
      computed = r.rows;
    }

    const profileOf = new Map(people.map((p) => [p.staffId, p]));
    const rows: CommissionReportRow[] = computed.map((r) => ({
      ...r,
      staffName: profileOf.get(r.staffId)?.staffName ?? '',
      kpiDetail: detailByStaff.get(r.staffId) ?? [],
      countsTowardGroup: profileOf.get(r.staffId)?.countsTowardGroup ?? true,
      carried: carriedOf.get(r.staffId) ?? null,
      orders: buildOrderRows(
        orderInputs.get(r.staffId) ?? [], detailByStaff.get(r.staffId) ?? [], r.personalCommissionCenti,
      ),
    }));
    // managers first, then sales; stable within tier.
    rows.sort((a, b) => (a.tier === 'manager' ? 0 : 1) - (b.tier === 'manager' ? 0 : 1));

    return {
      showroomId: sid,
      showroomName: people[0]?.showroomName || sid,
      showroomGoodsCenti: groupGoods,
      targetCenti,
      showroomKpiHit: groupGoods >= targetCenti,
      rows,
    };
  });

  if (overrideMode === 'chain') {
    warnings.push('Reporting-chain overrides are configured but the reporting tree lives in HouzsERP and is not read here yet, so every chain override is RM 0. Switch to showroom mode for a payout you can pay.');
  }

  /* What a lock of this period records. Its own orders win over a carried
     record of the same order: an order whose SO date moved into this period
     is recorded here at its full figures. */
  const record = new Map<string, OrderBaseline>();
  for (const b of carriedRecord) record.set(b.docNo, b);
  for (const b of own) record.set(b.docNo, b);

  return {
    from, to,
    config: reportConfig(config),
    showrooms,
    warnings,
    totalCenti: showrooms.reduce((s, sr) => s + sr.rows.reduce((t, r) => t + r.totalCenti, 0), 0),
    carry,
    baselines: [...record.values()].sort((a, b) => a.docNo.localeCompare(b.docNo)),
  };
}

/** RM with two decimals, for a warning sentence. */
const fmtCenti = (centi: number): string =>
  `RM ${(centi / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/* `id` keys the period count a quantity tier is judged on; `refs` is the whole
   series a rule covers. Dropping either here would pay a v4 rule as if it were
   v3 — on its first library id only, at its base amount. */
const toFlag = (k: CommissionKpiItem): ItemKpiFlag => ({
  id: k.id,
  flagType: k.flagType,
  ref: k.ref,
  refs: k.refs,
  bonusCenti: k.bonusCenti,
  qtyTiers: k.qtyTiers,
  countsAsRevenue: k.countsAsRevenue,
});

/* ── the upgrade-price resolver ────────────────────────────────────────────── */
/* Reproduces the Δ the POS charged when it SOLD the item, using the same shared
   `fabricTierAddon` + the same override resolution the Configurator uses. That
   is what keeps the reported add-on equal to the billed one. `prices` is the
   entry of the order's own day (lib/upgrade-prices.ts). */
export function makeUnitContext(
  catalog: ReadonlyArray<{ code: string; category: string; modelId: string | null }>,
  prices: Omit<DatedUpgradePrices, 'from'>,
): UnitContext {
  const product = new Map(catalog.map((p) => [p.code, p]));
  const fabric = new Map(prices.fabrics.map((f) => [f.id, f]));
  const modelOvr = new Map(prices.modelOverrides.map((o) => [o.modelId, o]));
  const compOvr = new Map<string, FabricTierModelOverride>(prices.compartmentOverrides.map((o) => [o.compartmentId, o]));

  return {
    /* The catalogue only carries POS-active SKUs, so a retired product resolves
       to null here. buildKpiUnits then reads a sofa from its own line's item
       group; anything else stays null and a CATEGORY rule does not fire on it.
       Deliberate: paying a category bonus on a guess is worse than not paying it. */
    categoryOf: (code) => product.get(code)?.category ?? null,

    /* Sen and centi are the same unit. Same pricing the sale used: base or a
       matched compartment price, plus the picked choices' extras. */
    specialPricesCenti: ({ codes, choices, compartments }) => Object.fromEntries(
      buildSpecialsPoolFromAddons(prices.specialAddons, codes, choices, compartments)
        .map((p) => [p.value, p.sellingPriceSen ?? 0]),
    ),

    fabricAddonMyr: ({ itemCodes, category, fabricId, compartments }) => {
      // No config loaded is "cannot resolve", NOT "no add-on".
      if (!prices.addonConfig) return null;
      // The Δ only exists for these two categories; anything else genuinely
      // charges nothing, which is a real zero.
      if (category !== 'SOFA' && category !== 'BEDFRAME') return 0;
      const f = fabric.get(fabricId);
      if (!f) return null; // flagged fabric we cannot price — say so
      const tier = category === 'SOFA' ? f.sofaTier : f.bedframeTier;

      const modelId = itemCodes.map((c) => product.get(c)?.modelId).find((m) => !!m) ?? null;
      const override = resolveFabricTierOverride(
        compartments,
        (modelId ? modelOvr.get(modelId) : null) ?? null,
        compOvr,
      );
      // WHOLE RINGGIT — the caller converts, once, in myrToCenti.
      return fabricTierAddon(category, tier, prices.addonConfig, override);
    },
  };
}
