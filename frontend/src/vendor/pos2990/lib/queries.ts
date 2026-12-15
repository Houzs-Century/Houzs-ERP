import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './apiClient';

/** Fabric library row, as 2990's apps/pos/src/lib/queries.ts returns it. */
export interface FabricLibraryRow {
  id: string;
  label: string;
  tier: string;
  defaultSurcharge: number;
  active: boolean;
  sortOrder: number;
  sofaTier: string | null;
  bedframeTier: string | null;
}

/** Fabric colour row, as 2990's POS returns it. */
export interface FabricColourRow {
  fabricId: string;
  colourId: string;
  label: string;
  cardName?: string | null;
  swatchHex: string | null;
  active: boolean;
  sortOrder: number;
}

/** One POS-sellable SKU: the fields the commission engine and the KPI rule
 *  picker read. */
export interface MfgCatalogRow {
  id: string;
  code: string;
  name: string;
  category: string;
  modelId: string | null;
}

/** A special add-on's choice, priced in sen like 2990's POS. */
export interface SpecialAddonChoice { label: string; extraSen: number }
/** A special add-on's option group. */
export interface SpecialAddonGroup { label: string; required: boolean; choices: SpecialAddonChoice[] }
/** An add-on's price on a build that carries this compartment. */
export interface SpecialAddonCompartmentPrice { compartment: string; sellingPriceSen: number }
/** Special add-on row, as 2990's POS returns it. */
export interface SpecialAddonRow {
  id: string;
  code: string;
  label: string;
  soDescription: string;
  categories: string[];
  sellingPriceSen: number;
  costPriceSen: number;
  optionGroups: SpecialAddonGroup[];
  compartmentPrices: SpecialAddonCompartmentPrice[];
  active: boolean;
  sortOrder: number;
}

/** The global fabric-tier add-on, whole ringgit. */
export interface FabricTierAddonConfigRow {
  sofaTier2Delta: number;
  sofaTier3Delta: number;
  bedframeTier2Delta: number;
  bedframeTier3Delta: number;
}

/** A Model's own fabric-tier add-on; null = the global one. */
export interface ModelFabricTierOverrideRow {
  modelId: string;
  modelName: string;
  modelCode: string | null;
  category: string | null;
  tier2Delta: number | null;
  tier3Delta: number | null;
}

/** A compartment's own fabric-tier add-on; null = the global one. */
export interface CompartmentFabricTierOverrideRow {
  compartmentId: string;
  tier2Delta: number | null;
  tier3Delta: number | null;
}

interface CatalogApiRow {
  id: string;
  code: string;
  name: string;
  category: string;
  model_id: string | null;
  product_models: { active: boolean } | { active: boolean }[] | null;
}

const KEY = 'pos2990';

/** Active fabrics, in the POS's order. */
export const useFabricLibrary = () =>
  useQuery({
    queryKey: [KEY, 'fabric-library'],
    staleTime: 60_000,
    queryFn: async (): Promise<FabricLibraryRow[]> => {
      const { fabrics } = await authedFetch<{ fabrics?: Array<Omit<FabricLibraryRow, 'sofaTier' | 'bedframeTier'> & { sofaTier?: string | null; bedframeTier?: string | null }> }>('/fabric-library');
      return (fabrics ?? [])
        .filter((r) => r.active)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((r) => ({
          id: r.id, label: r.label, tier: r.tier, defaultSurcharge: r.defaultSurcharge,
          active: r.active, sortOrder: r.sortOrder,
          sofaTier: r.sofaTier ?? null, bedframeTier: r.bedframeTier ?? null,
        }));
    },
  });

/** Active fabric colours, in the POS's order. */
export const useFabricColours = () =>
  useQuery({
    queryKey: [KEY, 'fabric-colours'],
    staleTime: 60_000,
    queryFn: async (): Promise<FabricColourRow[]> => {
      const { colours } = await authedFetch<{ colours?: FabricColourRow[] }>('/fabric-colours');
      return (colours ?? [])
        .filter((r) => r.active)
        .sort((a, b) => a.sortOrder - b.sortOrder);
    },
  });

/** The POS catalogue: POS-active SKUs whose Model is not switched off, the
 *  same list the POS sells from. */
export const useMfgCatalog = () =>
  useQuery({
    queryKey: [KEY, 'mfg-catalog'],
    staleTime: 60_000,
    queryFn: async (): Promise<MfgCatalogRow[]> => {
      const { products } = await authedFetch<{ products?: CatalogApiRow[] }>('/pos-pools/mfg-catalog?slim=1');
      return (products ?? []).flatMap((r) => {
        const model = Array.isArray(r.product_models) ? r.product_models[0] : r.product_models;
        if (model?.active === false) return [];
        return [{ id: r.id, code: r.code, name: r.name, category: r.category, modelId: r.model_id }];
      });
    },
  });

/** Every special add-on with its compartment prices. */
export const useSpecialAddons = () =>
  useQuery({
    queryKey: [KEY, 'special-addons'],
    staleTime: 60_000,
    queryFn: async (): Promise<SpecialAddonRow[]> => {
      const body = await authedFetch<{ addons?: Array<Omit<SpecialAddonRow, 'compartmentPrices'> & { compartmentPrices?: SpecialAddonCompartmentPrice[] }> }>('/special-addons');
      return (body.addons ?? []).map((a) => ({ ...a, compartmentPrices: a.compartmentPrices ?? [] }));
    },
  });

/** The global fabric-tier add-on. */
export const useFabricTierAddonConfig = () =>
  useQuery({
    queryKey: [KEY, 'fabric-tier-addon-config'],
    staleTime: 60_000,
    queryFn: async (): Promise<FabricTierAddonConfigRow> => {
      const body = await authedFetch<FabricTierAddonConfigRow>('/fabric-tier-addon');
      return {
        sofaTier2Delta: body.sofaTier2Delta,
        sofaTier3Delta: body.sofaTier3Delta,
        bedframeTier2Delta: body.bedframeTier2Delta,
        bedframeTier3Delta: body.bedframeTier3Delta,
      };
    },
  });

/** Models with their own fabric-tier add-on. */
export const useModelFabricTierOverrides = () =>
  useQuery({
    queryKey: [KEY, 'model-fabric-tier-overrides'],
    staleTime: 60_000,
    queryFn: () => authedFetch<ModelFabricTierOverrideRow[]>('/fabric-tier-addon/special'),
  });

/** Compartments with their own fabric-tier add-on. */
export const useCompartmentFabricTierOverrides = () =>
  useQuery({
    queryKey: [KEY, 'compartment-fabric-tier-overrides'],
    staleTime: 60_000,
    queryFn: () => authedFetch<CompartmentFabricTierOverrideRow[]>('/fabric-tier-addon/compartment-special'),
  });
