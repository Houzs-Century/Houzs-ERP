// ----------------------------------------------------------------------------
// Upgrade prices by the day they start (Houzs GET /upgrade-prices). Pure: the POS reads them in
// its lib/upgrade-prices.ts, and the AI Connector (owner 2026-12-25) for the same commission.
// ----------------------------------------------------------------------------

import type { FabricTier, FabricTierAddonConfig, FabricTierModelOverride } from '@2990s/shared/fabric-tier-addon';
import type { SpecialAddonRow } from '../../lib/queries';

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

/** The entry in force on a day: the last one that starts on or before it. */
export const upgradePricesOn = <T extends { from: string }>(dated: readonly T[], day: string): T | undefined =>
  dated.filter((d) => d.from <= day.slice(0, 10)).at(-1);
