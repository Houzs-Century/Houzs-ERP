// ----------------------------------------------------------------------------
// The commission CALCULATION, run in the POS.
//
// Loo 2026-08-31: "所有的 commission 机制只会在 POS 这边去算". This is that —
// the one place the two backends meet. Config, salespeople and KPI rules come
// from 2990 (commission-api.ts); the ORDERS and their item lines come from
// Houzs, because that is where every POS sale is written. Neither side can do
// this alone, and the POS holds a session for both.
//
// The ARITHMETIC is not here. It is `@2990s/shared/hr-commission` — the same
// pure module the API imports — so there is exactly one implementation of a
// payout and it is unit-tested away from any network.
//
// ── WHAT THIS FILE IS RESPONSIBLE FOR ───────────────────────────────────────
//   1. loading the inputs
//   2. reducing SO lines to KPI units (commission-kpi-units.ts, pure)
//   3. subtracting the item-KPI exclusion from each seller's goods
//   4. grouping by showroom and calling the engine
//   5. saying loudly when an input was missing, instead of paying RM 0
//
// ── MISSING DATA IS AN ERROR, NOT A ZERO ────────────────────────────────────
// There is no `?? 0` on any money path that could be hiding a failed read. RM 0
// is a legitimate commission (sold nothing); it must never also be how this
// module says "I could not read the rates" or "the KPI rules failed to load".
// Every such case surfaces in `warnings` and, where it would change a payout,
// stops the report rather than shading it.
// ----------------------------------------------------------------------------

import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import {
  EXCLUDED_EARN_GROUP_BONUS,
  computeChainCommission,
  computeShowroomGroup,
  groupGoodsCenti,
  kpiFlagKey,
  showroomTargetCenti,
  type CommissionConfig,
  type CommissionRow,
  type ItemKpiFlag,
} from '@2990s/shared/hr-commission';
import {
  carriedBaselines, carriedByStaff, carriedChanges,
  type CarriedChange, type CarriedTotals, type OrderBaseline,
} from '@2990s/shared/hr-commission-carry';
import { fabricTierAddon, type FabricTier, type FabricTierModelOverride } from '@2990s/shared/fabric-tier-addon';
import { resolveFabricTierOverride } from '@2990s/shared';
import { buildSpecialsPoolFromAddons } from '@2990s/shared/mfg-pricing';
import { authedFetch } from './apiClient';
import { readMoney } from './houzs-money-keys';
import {
  addCarriedUnits, addOrderUnits, flagsInForce, negativeTallies, orderFigures, settleKpiTallies,
  type CommissionKpiDetail, type CommissionLine, type KpiTallies, type UnitContext,
} from './commission-kpi-units';
import {
  useCommissionConfig, useCommissionKpiItems, useCommissionOverrideLevels,
  useCommissionProfiles, useLockedState, usePayoutPeriod, useShowroomTargets,
  type CommissionKpiItem, type CommissionProfile,
} from './commission-api';
import { useCommissionRevenue, type CommissionOrder } from './commission-revenue-queries';
import { buildOrderRows, type CommissionOrderRow, type OrderRowInput } from './commission-order-rows';
import {
  useCompartmentFabricTierOverrides, useFabricLibrary, useFabricTierAddonConfig,
  useMfgCatalog, useModelFabricTierOverrides, useSpecialAddons, type SpecialAddonRow,
} from './queries';
import { describeKpiRule } from './kpi-rule-targets';
import { useKpiTargets } from './kpi-rule-targets-queries';

/* ── SO item lines ─────────────────────────────────────────────────────────── */

/** Orders per read of GET /mfg-sales-orders/lines-batch (the route takes 200). */
export const LINES_CHUNK = 100;

/** Doc numbers in sorted chunks, so a chunk keeps its cache key whatever order
 *  the same orders arrive in. */
export const chunkDocNos = (docNos: string[], size: number): string[][] => {
  const sorted = [...new Set(docNos)].sort();
  const out: string[][] = [];
  for (let i = 0; i < sorted.length; i += size) out.push(sorted.slice(i, i + size));
  return out;
};

export interface OrderLines { docNo: string; lines: CommissionLine[] }

/** An HTTP 404 from either client: the POS one throws "404 …", the ERP one
 *  carries `status`. */
const isNotFound = (e: unknown): boolean =>
  (typeof e === 'object' && e !== null && (e as { status?: unknown }).status === 404)
  || (e instanceof Error && /^404\b/.test(e.message));

/** One GET /:docNo/items per order, six at a time: the way before the batch route. */
const readOneByOne = async (docNos: string[]): Promise<OrderLines[]> => {
  const out: OrderLines[] = [];
  for (let i = 0; i < docNos.length; i += 6) {
    out.push(...await Promise.all(docNos.slice(i, i + 6).map(async (docNo) => {
      const body = await authedFetch<{ items?: Record<string, unknown>[] }>(
        `/mfg-sales-orders/${encodeURIComponent(docNo)}/items`,
      );
      return { docNo, lines: (body.items ?? []).filter(notCancelled).map(toLine) };
    })));
  }
  return out;
};

/** The lines of a chunk of orders in one read. One read per order took 25 s
 *  for a 234-order period (owner 2026-12-10 「加载很慢」). A backend without the
 *  batch route answers 404, and the chunk is then read one order at a time.
 *  An order missing from the answer is a failed read, never an empty order. */
export const readLinesChunk = async (docNos: string[]): Promise<OrderLines[]> => {
  let body: { lines?: Record<string, Record<string, unknown>[] | undefined> };
  try {
    body = await authedFetch(`/mfg-sales-orders/lines-batch?docNos=${docNos.map(encodeURIComponent).join(',')}`);
  } catch (e) {
    if (isNotFound(e)) return readOneByOne(docNos);
    throw e;
  }
  const byDoc = body.lines ?? {};
  const missing = docNos.filter((d) => !Array.isArray(byDoc[d]));
  if (missing.length > 0) {
    throw new Error(`The lines of ${missing.length} order(s) could not be read: ${missing.slice(0, 5).join(', ')}`);
  }
  return docNos.map((docNo) => ({ docNo, lines: (byDoc[docNo] ?? []).filter(notCancelled).map(toLine) }));
};

const useSoLines = (chunks: string[][], enabled: boolean) =>
  useQueries({
    queries: chunks.map((chunk) => ({
      queryKey: ['commission', 'so-lines', chunk],
      enabled,
      // Lines of a past order do not change; a long stale time keeps re-opening
      // the report from re-reading the whole month.
      staleTime: 10 * 60_000,
      queryFn: () => readLinesChunk(chunk),
    })),
  });

const notCancelled = (r: Record<string, unknown>): boolean => r.cancelled !== true;

const str = (v: unknown): string | null => {
  const s = String(v ?? '').trim();
  return s || null;
};

export const toLine = (r: Record<string, unknown>): CommissionLine => {
  const variants = (r.variants ?? {}) as Record<string, unknown>;
  const specials = Array.isArray(variants.specials) ? variants.specials : [];
  return {
    itemCode: String(r.item_code ?? ''),
    qty: Number(r.qty ?? 0),
    totalCenti: readMoney(r, 'total'),
    specialSurchargeCenti: readMoney(r, 'special_order_price'),
    itemGroup: str(r.item_group),
    buildKey: str(variants.buildKey),
    fabricId: str(variants.fabricId),
    /* The handover writes the add-on CODES as plain strings
       (pos-handover-so.ts: `v.specials = config.specialIds`). The `{ code }`
       shape is kept in case an older order carries it. */
    specialCodes: specials
      .map((s) => str(typeof s === 'string' ? s : (s as { code?: unknown })?.code))
      .filter((s): s is string => !!s),
    specialChoices: (variants.specialChoices && typeof variants.specialChoices === 'object'
      ? variants.specialChoices : {}) as Record<string, string[]>,
    /* A persisted split build STRIPS variants.cells, so the compartment comes
       off the module's own SKU suffix — `ANNSA-1A(LHF)` → `1A(LHF)`. That is the
       key the per-compartment fabric override (migration 0184) is stored under. */
    compartmentCode: compartmentOf(String(r.item_code ?? '')),
  };
};

/** The compartment code a module SKU occupies: everything after the FIRST dash.
 *  `ANNSA-1A(LHF)` → `1A(LHF)`. Returns null when the code carries no suffix. */
export const compartmentOf = (itemCode: string): string | null => {
  const i = itemCode.indexOf('-');
  return i > 0 ? itemCode.slice(i + 1) || null : null;
};

/* ── the report ────────────────────────────────────────────────────────────── */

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
  config: CommissionConfig & { overrideMode: 'showroom' | 'chain' };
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

/**
 * Compute one period.
 *
 * `isLoading` covers every input including the per-order line reads, so the
 * screen never renders a half-loaded payout that looks complete.
 */
export function useCommissionReport(from: string, to: string) {
  const configQ = useCommissionConfig();
  const profilesQ = useCommissionProfiles();
  const kpiQ = useCommissionKpiItems();
  const levelsQ = useCommissionOverrideLevels();
  const targetsQ = useShowroomTargets();
  const revenueQ = useCommissionRevenue(from, to);
  const closedQ = usePayoutPeriod(from, to);
  const lockedQ = useLockedState();

  // Catalogue + fabric-tier inputs. Only the fabric ones are conditional; the
  // catalogue is already cached by the rest of the POS.
  const catalogQ = useMfgCatalog();
  const fabricsQ = useFabricLibrary();
  const addonCfgQ = useFabricTierAddonConfig();
  const modelOvrQ = useModelFabricTierOverrides();
  const compOvrQ = useCompartmentFabricTierOverrides();
  const specialsQ = useSpecialAddons();
  /* What to CALL each rule (EMBRACE, not EM) and whether its refs still exist.
     Display only: it never gates the payout, so it is not in isLoading — a
     report waits for money, not for names, and falls back to the stored label. */
  const targets = useKpiTargets();

  const orders: CommissionOrder[] = useMemo(() => revenueQ.data?.orders ?? [], [revenueQ.data]);

  /* ── v5 carry: later changes to locked periods' orders ──────────────────────
     Only the period that starts the day after the latest lock pays them (his
     pick A, 2026-12-09), so only that range re-reads the locked orders. */
  const locked = lockedQ.data ?? null;
  const carryApplies = !!locked && locked.landsOn === from && locked.readFrom !== null && locked.readTo !== null;
  const lockedRevenueQ = useCommissionRevenue(carryApplies ? locked.readFrom ?? '' : '', carryApplies ? locked.readTo ?? '' : '');
  const baselineOf = useMemo(
    () => new Map((carryApplies ? locked.baselines : []).map((b) => [b.docNo, b])),
    [carryApplies, locked],
  );
  const lockedOrders: CommissionOrder[] = useMemo(
    () => (carryApplies ? lockedRevenueQ.data?.orders ?? [] : []),
    [carryApplies, lockedRevenueQ.data],
  );
  /* An order whose goods and salesperson match its record is taken as
     unchanged and its lines are not re-read: re-reading every locked order on
     every open would be hundreds of requests a month. The cost: a swap that
     keeps the goods to the cent (one fabric for another at the same price)
     keeps the KPI units it was locked with. */
  const changedLocked = useMemo(
    () => lockedOrders.filter((o) => {
      const b = baselineOf.get(o.docNo);
      return !b || b.staffId !== o.salespersonId || b.goodsCenti !== o.goodsCenti;
    }),
    [lockedOrders, baselineOf],
  );

  /* The line pass is only worth its requests when a KPI rule could actually
     fire. With no active rule the bonus is 0 and the exclusion is 0 for every
     unit, so the whole month of item reads is skipped. */
  const activeItems: CommissionKpiItem[] = useMemo(
    () => (kpiQ.data ?? []).filter((k) => k.active),
    [kpiQ.data],
  );
  const activeFlags: ItemKpiFlag[] = useMemo(() => activeItems.map(toFlag), [activeItems]);
  // This period's orders and the changed locked ones: disjoint, by SO date.
  const docNos = useMemo(
    () => [...new Set([...orders, ...changedLocked].map((o) => o.docNo))],
    [orders, changedLocked],
  );
  const needLines = activeFlags.length > 0 && docNos.length > 0;
  // A special rule takes off its add-on's price, read from the add-on list.
  const needSpecials = needLines && activeFlags.some((f) => f.flagType === 'special');
  /* This period's chunks first and on their own: the changed locked orders
     arrive later and must not re-cut, and so re-read, the period's chunks. */
  const lineChunks = useMemo(() => {
    const ownDocs = new Set(orders.map((o) => o.docNo));
    return [
      ...chunkDocNos([...ownDocs], LINES_CHUNK),
      ...chunkDocNos(changedLocked.map((o) => o.docNo).filter((d) => !ownDocs.has(d)), LINES_CHUNK),
    ];
  }, [orders, changedLocked]);
  const lineQs = useSoLines(lineChunks, needLines);
  const linesLoading = needLines && lineQs.some((q) => q.isLoading || q.isFetching);
  const linesError = lineQs.find((q) => q.error)?.error ?? null;

  const isLoading =
    configQ.isLoading || profilesQ.isLoading || kpiQ.isLoading || levelsQ.isLoading
    || targetsQ.isLoading || revenueQ.isLoading || closedQ.isLoading || lockedQ.isLoading
    || (carryApplies && lockedRevenueQ.isLoading) || linesLoading
    || (needSpecials && specialsQ.isLoading);

  /* A failed read of ANY input is an error, never a quiet zero: an empty KPI
     rule list and a failed KPI read must not produce the same payout. The lock
     record is an input too: without it the changes since the lock are unknown. */
  const error =
    configQ.error ?? profilesQ.error ?? kpiQ.error ?? levelsQ.error ?? targetsQ.error
    ?? revenueQ.error ?? closedQ.error ?? lockedQ.error
    ?? (carryApplies ? lockedRevenueQ.error : null) ?? linesError
    ?? (needSpecials ? specialsQ.error : null) ?? null;

  const report: CommissionReport | null = useMemo(() => {
    if (isLoading || error) return null;
    const config = configQ.data;
    const profiles = profilesQ.data;
    if (!config || !profiles) return null;

    const warnings: string[] = [];
    if (revenueQ.data?.truncated) {
      warnings.push('This range holds more orders than one read can cover, so the figures are incomplete. Narrow the range — a payout period is normally one month.');
    }

    /* ── item-KPI pass ───────────────────────────────────────────────────── */
    const ctx = makeUnitContext({
      catalog: catalogQ.data ?? [],
      fabrics: fabricsQ.data ?? [],
      addonConfig: addonCfgQ.data ?? null,
      modelOverrides: modelOvrQ.data ?? [],
      compartmentOverrides: compOvrQ.data ?? [],
      specialAddons: specialsQ.data ?? null,
    });

    const bonusByStaff = new Map<string, number>();
    const excludedByStaff = new Map<string, number>();
    /* staff -> rule -> units counted over the WHOLE period, per order. A
       quantity tier (v4) is judged on that count, so nothing is paid until
       every order has been counted — see settleKpiTallies. */
    const tallies: KpiTallies = new Map();
    const detailByStaff = new Map<string, CommissionKpiDetail[]>();
    const unresolved = new Set<string>();
    const flagByKey = new Map(activeFlags.map((f) => [kpiFlagKey(f), f]));
    const linesOf = new Map<string, CommissionLine[]>();
    for (const q of lineQs) for (const o of q.data ?? []) linesOf.set(o.docNo, o.lines);

    /* What each rule is called today — its series, not the code it was saved
       under — falling back to the stored label while the sources load. */
    const itemById = new Map(activeItems.map((k) => [k.id, k]));
    const nameOf = (k: CommissionKpiItem): string =>
      targets.ready[k.flagType] ? describeKpiRule(k, targets.options).name : (k.label || k.ref);
    const labelOfFlag = (f: ItemKpiFlag): string => {
      const k = f.id ? itemById.get(f.id) : undefined;
      return k ? nameOf(k) : f.ref;
    };

    /** One order as a lock records it, under the rules in force on its SO date. */
    const figuresOf = (o: CommissionOrder): OrderBaseline => {
      const lines = linesOf.get(o.docNo);
      const flags = flagsInForce(activeItems, o.soDate).map(toFlag);
      if (!lines || flags.length === 0) {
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

    /* ── v5 carry ─────────────────────────────────────────────────────────── */
    let carry: CommissionCarry | null = null;
    let carriedRecord: OrderBaseline[] = [];
    const carriedOf = new Map<string, CarriedTotals>();
    if (carryApplies && locked) {
      if (lockedRevenueQ.data?.truncated) {
        warnings.push('The locked periods hold more orders than one read can cover, so some changes made after a lock may be missing from this period.');
      }
      /* Today's figures for every order of the locked periods; an unchanged one
         is its record (see changedLocked). */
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
        warnings.push(`${unplaced} KPI unit(s) changed after a lock belong to a rule that is no longer active, so they are neither paid nor taken back here.`);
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
        targets.ready[k.flagType]
        && describeKpiRule(k, targets.options).state === 'missing'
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
      totalCenti: o.totalCenti, goodsKnown: o.goodsKnown, carried: null,
    }));
    const lockedSoDate = new Map(lockedOrders.map((o) => [o.docNo, o.soDate]));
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
        warnings.push(`${p.staffName || p.staffCode}: ${-t.qty} unit(s) of ${labelOfFlag(t.flag)} taken back after the last lock exceed this period's units, so they are not deducted here.`);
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

    const levels = (levelsQ.data ?? [])
      .filter((l) => l.active)
      .map((l) => ({ level: l.level, rateBps: l.rateBps }));

    if (config.overrideMode === 'chain' && levels.length === 0) {
      warnings.push('Commission is set to reporting-chain mode but no override levels are configured, so every manager earns RM 0 override. Add the levels in Setup, or switch back to showroom mode.');
    }

    const engineConfig: CommissionConfig = {
      baseBps: config.baseBps,
      personalKpiThresholdCenti: config.personalKpiThresholdCenti,
      personalKpiBonusBps: config.personalKpiBonusBps,
      showroomKpiThresholdCenti: config.showroomKpiThresholdCenti,
      showroomKpiBonusBps: config.showroomKpiBonusBps,
      overrideBaseBps: config.overrideBaseBps,
      overrideKpiBonusBps: config.overrideKpiBonusBps,
    };
    const showroomTargets = targetsQ.data ?? [];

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
      const targetCenti = showroomTargetCenti(engineConfig, showroomTargets, sid);
      const roomConfig: CommissionConfig = { ...engineConfig, showroomKpiThresholdCenti: targetCenti };

      let groupGoods: number;
      let computed: CommissionRow[];
      if (config.overrideMode === 'chain') {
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

    if (config.overrideMode === 'chain') {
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
      config: { ...engineConfig, overrideMode: config.overrideMode },
      showrooms,
      warnings,
      totalCenti: showrooms.reduce((s, sr) => s + sr.rows.reduce((t, r) => t + r.totalCenti, 0), 0),
      carry,
      baselines: [...record.values()].sort((a, b) => a.docNo.localeCompare(b.docNo)),
    };
    // lineQs is a new array identity each render; its DATA is what matters, and
    // that changes only when a query resolves — which also flips linesLoading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isLoading, error, configQ.data, profilesQ.data, kpiQ.data, levelsQ.data, targetsQ.data,
    revenueQ.data, catalogQ.data, fabricsQ.data, addonCfgQ.data, modelOvrQ.data,
    compOvrQ.data, specialsQ.data, activeItems, activeFlags, orders, from, to,
    targets.options, targets.ready, carryApplies, locked, lockedRevenueQ.data,
    lockedOrders, changedLocked, baselineOf,
  ]);

  return { report, closed: closedQ.data ?? null, locked, isLoading, error };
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

/* ── the fabric-tier add-on resolver ───────────────────────────────────────── */
/* Reproduces the Δ the POS charged when it SOLD the item, using the same shared
   `fabricTierAddon` + the same override resolution the Configurator uses. That
   is what keeps the reported add-on equal to the billed one.
   ⚠️ It reads the CURRENT tier settings, so it is exact unless a tier price
   changed between the sale and the payout. */
export function makeUnitContext(src: {
  catalog: Array<{ code: string; category: string; modelId: string | null }>;
  fabrics: Array<{ id: string; sofaTier: string | null; bedframeTier: string | null }>;
  addonConfig: { sofaTier2Delta: number; sofaTier3Delta: number; bedframeTier2Delta: number; bedframeTier3Delta: number } | null;
  modelOverrides: Array<{ modelId: string; tier2Delta: number | null; tier3Delta: number | null }>;
  compartmentOverrides: Array<{ compartmentId: string; tier2Delta: number | null; tier3Delta: number | null }>;
  specialAddons: SpecialAddonRow[] | null;
}): UnitContext {
  const product = new Map(src.catalog.map((p) => [p.code, p]));
  const fabric = new Map(src.fabrics.map((f) => [f.id, f]));
  const modelOvr = new Map(src.modelOverrides.map((o) => [o.modelId, { tier2Delta: o.tier2Delta, tier3Delta: o.tier3Delta }]));
  const compOvr = new Map<string, FabricTierModelOverride>(
    src.compartmentOverrides.map((o) => [o.compartmentId, { tier2Delta: o.tier2Delta, tier3Delta: o.tier3Delta }]),
  );

  return {
    /* The catalogue only carries POS-active SKUs, so a retired product resolves
       to null here. buildKpiUnits then reads a sofa from its own line's item
       group; anything else stays null and a CATEGORY rule does not fire on it.
       Deliberate: paying a category bonus on a guess is worse than not paying it. */
    categoryOf: (code) => product.get(code)?.category ?? null,

    /* Sen and centi are the same unit. Same pricing the sale used: base or a
       matched compartment price, plus the picked choices' extras. */
    specialPricesCenti: ({ codes, choices, compartments }) => src.specialAddons
      ? Object.fromEntries(
        buildSpecialsPoolFromAddons(src.specialAddons, codes, choices, compartments)
          .map((p) => [p.value, p.sellingPriceSen ?? 0]),
      )
      : null,

    fabricAddonMyr: ({ itemCodes, category, fabricId, compartments }) => {
      // No config loaded is "cannot resolve", NOT "no add-on".
      if (!src.addonConfig) return null;
      // The Δ only exists for these two categories; anything else genuinely
      // charges nothing, which is a real zero.
      if (category !== 'SOFA' && category !== 'BEDFRAME') return 0;
      const f = fabric.get(fabricId);
      if (!f) return null; // flagged fabric we cannot price — say so
      const tier = (category === 'SOFA' ? f.sofaTier : f.bedframeTier) as FabricTier | null;

      const modelId = itemCodes.map((c) => product.get(c)?.modelId).find((m) => !!m) ?? null;
      const override = resolveFabricTierOverride(
        compartments,
        (modelId ? modelOvr.get(modelId) : null) ?? null,
        compOvr,
      );
      // WHOLE RINGGIT — the caller converts, once, in myrToCenti.
      return fabricTierAddon(category, tier, src.addonConfig, override);
    },
  };
}
