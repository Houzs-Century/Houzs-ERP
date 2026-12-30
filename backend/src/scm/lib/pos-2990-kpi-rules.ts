import type { DeliveryFeesOwed, PosKpiRule } from './pos-kpi-split';
import { outsideBearer } from './outside-bearer';

/** 2990's API. Commission rules for company 2 live there, not in
 *  scm.hr_item_kpi (owner 2026-08-31: commission runs in the POS). A constant,
 *  not an env var: it is a public address, the same one the POS bundle uses. */
export const POS_2990_API = 'https://api.2990shome.com';

const TTL_MS = 60_000;

/** What 2990's API says the My-orders tiles need besides the orders. */
export interface Pos2990TileRules {
  rules: PosKpiRule[];
  /** Delivery fees not collected on old orders, in sen by SO number (2990's owner 2026-12-23). */
  deliveryFees: DeliveryFeesOwed;
}

let cached: ({ at: number } & Pos2990TileRules) | null = null;

/** Test hook. */
export const clearPos2990KpiRulesCache = (): void => { cached = null; };

const IS_FLAG_TYPE: Record<PosKpiRule['flagType'], true> = { product: true, category: true, fabric: true, special: true };

const asRule = (raw: unknown): PosKpiRule | null => {
  const r = (raw ?? {}) as Record<string, unknown>;
  const flagType = r.flagType as PosKpiRule['flagType'];
  if (!Object.hasOwn(IS_FLAG_TYPE, flagType)) return null;
  const refs = Array.isArray(r.refs) ? r.refs.map((x: unknown) => String(x ?? '').trim()).filter(Boolean) : [];
  if (refs.length === 0) return null;
  return {
    flagType,
    refs,
    countsAsRevenue: r.countsAsRevenue === true,
    effectiveFrom: typeof r.effectiveFrom === 'string' && r.effectiveFrom ? r.effectiveFrom.slice(0, 10) : null,
  };
};

const asDeliveryFees = (raw: unknown): DeliveryFeesOwed => {
  if (raw === undefined) return new Map();
  if (!Array.isArray(raw)) throw new Error('2990_rules_bad_body');
  return new Map(raw.map((x: unknown) => {
    const r = (x ?? {}) as Record<string, unknown>;
    const sen = r.amountCenti;
    if (typeof r.docNo !== 'string' || !r.docNo || typeof sen !== 'number' || !(sen > 0)) throw new Error('2990_rules_bad_body');
    return [r.docNo, sen] as const;
  }));
};

/** The active 2990 KPI rules and the delivery fees not collected, read with the caller's own Houzs bearer (2990
 *  checks it against Houzs /auth/me, so no shared secret). One read per minute
 *  per isolate: the rules are the same for every caller.
 *  Throws on any failure; the caller decides what the tile shows. */
export async function loadPos2990KpiRules(
  authorization: string | undefined,
  fetcher: typeof fetch = fetch,
  now: number = Date.now(),
): Promise<Pos2990TileRules> {
  if (cached && now - cached.at < TTL_MS) return cached;
  const bearer = outsideBearer(authorization);
  if (!bearer) throw new Error('no_bearer');
  const res = await fetcher(`${POS_2990_API}/commission/item-kpi/tile`, {
    headers: { Authorization: bearer },
    signal: AbortSignal.timeout(4_000),
  });
  if (!res.ok) throw new Error(`2990_rules_http_${res.status}`);
  const body = (await res.json()) as { rules?: unknown; deliveryFeesNotCollected?: unknown };
  if (!Array.isArray(body.rules)) throw new Error('2990_rules_bad_body');
  const rules = body.rules.map(asRule).filter((r): r is PosKpiRule => r !== null);
  cached = { at: now, rules, deliveryFees: asDeliveryFees(body.deliveryFeesNotCollected) };
  return cached;
}
