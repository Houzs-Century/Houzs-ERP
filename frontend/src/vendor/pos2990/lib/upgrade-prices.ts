// ----------------------------------------------------------------------------
// Upgrade prices by the day they start (Houzs GET /upgrade-prices).
//
// The live tables hold today's price, which an order is billed at when it is
// keyed. This is what each price was, and will be, day by day: the commission
// takes out of an order the price of that order's own day (owner 2026-12-15),
// and the price pages show a change that has not started yet.
// ----------------------------------------------------------------------------

import { useQuery } from '@tanstack/react-query';
import type { FabricTier, FabricTierAddonConfig, FabricTierModelOverride } from '@2990s/shared/fabric-tier-addon';
import { authedFetch } from './apiClient';
import type { SpecialAddonRow } from './queries';

/** Every upgrade price from one day on, until the next entry. */
export interface DatedUpgradePrices {
  /** YYYY-MM-DD, Malaysia. */
  from: string;
  addonConfig: FabricTierAddonConfig | null;
  fabrics: Array<{ id: string; sofaTier: FabricTier | null; bedframeTier: FabricTier | null }>;
  modelOverrides: Array<{ modelId: string } & FabricTierModelOverride>;
  compartmentOverrides: Array<{ compartmentId: string } & FabricTierModelOverride>;
  specialAddons: Array<Pick<SpecialAddonRow, 'code' | 'sellingPriceSen' | 'optionGroups' | 'compartmentPrices'>>;
}

export type UpgradePriceKind = 'amounts' | 'series' | 'model' | 'compartment' | 'special';

/** One item's prices changing on one day; `was` and `now` hold only what changed. */
export interface UpgradePriceChange {
  id: string;
  kind: UpgradePriceKind;
  /** Fabric id, model id, compartment code or add-on code; '' for the four amounts. */
  ref: string;
  startsOn: string;
  /** Not started yet, so it can still be cancelled. */
  waiting: boolean;
  was: Record<string, unknown>;
  now: Record<string, unknown>;
}

/** The entry in force on a day: the last one that starts on or before it. */
export const upgradePricesOn = <T extends { from: string }>(dated: readonly T[], day: string): T | undefined =>
  dated.filter((d) => d.from <= day.slice(0, 10)).at(-1);

export const useUpgradePrices = () =>
  useQuery({
    queryKey: ['upgrade-prices'],
    staleTime: 60_000,
    queryFn: async () => {
      const body = await authedFetch<{ prices?: DatedUpgradePrices[]; changes?: UpgradePriceChange[] }>('/upgrade-prices');
      // A company always has its four amounts, so an empty answer is a failed read.
      if (!body.prices?.length) throw new Error('The upgrade prices came back empty.');
      return { prices: body.prices, changes: body.changes ?? [] };
    },
  });
