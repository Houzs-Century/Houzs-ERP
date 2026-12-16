// owner 2026-12-15: the commission takes an order's upgrades out at the prices of its own SO
// date. The live tables hold today's price; scm.upgrade_price_changes what changed on which day.
import type { Env } from '../../types';
import { getSupabaseService } from '../../db/supabase';
import type { FabricTier, FabricTierAddonConfig, FabricTierModelOverride } from '../shared/fabric-tier-addon';
import type { SpecialAddonDef } from '../shared/mfg-pricing';
import { compartmentPricesFromRow } from './mfg-pricing-recompute';
import { paginateAll } from './paginate-all';

export type UpgradePriceKind = 'amounts' | 'series' | 'model' | 'compartment' | 'special';

type Fields = Record<string, unknown>;

/** `ref`: fabric id, model id, compartment id or add-on code; empty for the company amounts. */
export type UpgradePriceRow = {
  id: string;
  kind: UpgradePriceKind;
  ref: string;
  starts_on: string;
  changes: Fields;
  applied_at: string | null;
};

/** Every upgrade price from one day on, until the next entry. */
export type DatedUpgradePrices = {
  from: string;
  addonConfig: FabricTierAddonConfig | null;
  fabrics: Array<{ id: string; sofaTier: FabricTier | null; bedframeTier: FabricTier | null }>;
  modelOverrides: Array<{ modelId: string } & FabricTierModelOverride>;
  compartmentOverrides: Array<{ compartmentId: string } & FabricTierModelOverride>;
  specialAddons: SpecialAddonDef[];
};

export type UpgradePriceChange = {
  id: string;
  kind: UpgradePriceKind;
  ref: string;
  startsOn: string;
  waiting: boolean;
  was: Fields;
  now: Fields;
};

const BASELINE_DAY = '2000-01-01';

const toCamel = (changes: Fields): Fields =>
  Object.fromEntries(Object.entries(changes).map(([k, v]) => [k.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase()), v]));
export const toColumns = (changes: Fields): Fields =>
  Object.fromEntries(Object.entries(changes).map(([k, v]) => [k.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`), v]));

const snapshot = (from: string, items: Map<string, { kind: UpgradePriceKind; ref: string; fields: Fields }>): DatedUpgradePrices => {
  const of = (kind: UpgradePriceKind) => [...items.values()].filter((i) => i.kind === kind);
  const own = (kind: UpgradePriceKind) => of(kind)
    .map(({ ref, fields }) => ({
      ref, tier2Delta: (fields.tier2Delta ?? null) as number | null, tier3Delta: (fields.tier3Delta ?? null) as number | null,
    }))
    .filter((o) => o.tier2Delta !== null || o.tier3Delta !== null);
  const amounts = of('amounts').at(0)?.fields;
  const amount = (field: keyof FabricTierAddonConfig) => Number(amounts?.[field] ?? 0);
  return {
    from,
    addonConfig: amounts ? {
      sofaTier2Delta: amount('sofaTier2Delta'), sofaTier3Delta: amount('sofaTier3Delta'),
      bedframeTier2Delta: amount('bedframeTier2Delta'), bedframeTier3Delta: amount('bedframeTier3Delta'),
    } : null,
    fabrics: of('series').map(({ ref, fields }) => ({
      id: ref, sofaTier: (fields.sofaTier ?? null) as FabricTier | null, bedframeTier: (fields.bedframeTier ?? null) as FabricTier | null,
    })),
    modelOverrides: own('model').map(({ ref, ...delta }) => ({ modelId: ref, ...delta })),
    compartmentOverrides: own('compartment').map(({ ref, ...delta }) => ({ compartmentId: ref, ...delta })),
    specialAddons: of('special').map(({ ref, fields }) => ({
      code: ref,
      sellingPriceSen: Number(fields.sellingPriceSen ?? 0),
      optionGroups: (fields.optionGroups ?? []) as SpecialAddonDef['optionGroups'],
      compartmentPrices: compartmentPricesFromRow(fields.compartmentPrices),
    })),
  };
};

/** The prices of each stretch between two start dates, oldest first, and what changed
 *  when. A field a change leaves as it was is not listed. */
export function foldUpgradePrices(rows: readonly UpgradePriceRow[]): { prices: DatedUpgradePrices[]; changes: UpgradePriceChange[] } {
  const items = new Map<string, { kind: UpgradePriceKind; ref: string; fields: Fields }>();
  const prices: DatedUpgradePrices[] = [];
  const changes: UpgradePriceChange[] = [];
  const sorted = [...rows].sort((a, b) => a.starts_on.localeCompare(b.starts_on));
  sorted.forEach((r, i) => {
    const key = `${r.kind}:${r.ref}`;
    const before = items.get(key)?.fields ?? {};
    const fields = toCamel(r.changes);
    const moved = Object.keys(fields).filter((k) => JSON.stringify(fields[k]) !== JSON.stringify(before[k] ?? null));
    if (r.starts_on !== BASELINE_DAY && moved.length > 0) {
      changes.push({
        id: r.id, kind: r.kind, ref: r.ref, startsOn: r.starts_on, waiting: r.applied_at === null,
        was: Object.fromEntries(moved.map((k) => [k, before[k] ?? null])),
        now: Object.fromEntries(moved.map((k) => [k, fields[k]])),
      });
    }
    items.set(key, { kind: r.kind, ref: r.ref, fields: { ...before, ...fields } });
    if (sorted[i + 1]?.starts_on !== r.starts_on) prices.push(snapshot(r.starts_on, items));
  });
  return { prices, changes };
}

export async function loadUpgradePrices(sb: Pick<ReturnType<typeof getSupabaseService>, 'from'>, companyId: number) {
  const { data, error } = await paginateAll<UpgradePriceRow>((from, to) => sb
    .from('upgrade_price_changes')
    .select('id, kind, ref, starts_on, changes, applied_at')
    .eq('company_id', companyId)
    .order('starts_on')
    .order('id')
    .range(from, to));
  if (error) throw new Error(`upgrade_prices_failed: ${error.message}`);
  return foldUpgradePrices(data ?? []);
}

/** The entry in force on a day: the last one that starts on or before it. */
export const upgradePricesOn = <T extends { from: string }>(dated: readonly T[], day: string): T | null =>
  dated.filter((d) => d.from <= day.slice(0, 10)).at(-1) ?? null;

/** Cron: a change whose day has come goes on the live tables. */
export async function applyDueUpgradePrices(env: Env): Promise<number> {
  const { data, error } = await getSupabaseService(env).rpc('fn_apply_due_upgrade_prices');
  if (error) throw new Error(error.message);
  const { applied, failed } = data as { applied: number; failed: string[] };
  if (failed.length > 0) throw new Error(`${failed.length} upgrade price(s) could not be applied: ${failed.join('; ')}`);
  return applied;
}
