
/** The levels a fabric sells a 2990 sofa or bedframe at (2990 owner 2026-12-27). Staff
 *  see them as Price 1-6, in the order of SOFA_PRICE_TIERS. The code is what is
 *  stored, and what one means never changes: PRICE_4 has been full leather since
 *  2026-12-25, so it still is, on every price, fabric and old order, now that the
 *  POS calls it Price 5. Half thick and full thick leather have codes of their own.
 *  Costing knows PRICE_1-4 only. */
export type SofaPriceTier = 'PRICE_1' | 'PRICE_2' | 'PRICE_3' | 'PRICE_HTL' | 'PRICE_4' | 'PRICE_FTL';

/** Every level, Price 1 first. */
export const SOFA_PRICE_TIERS: readonly SofaPriceTier[] = ['PRICE_1', 'PRICE_2', 'PRICE_3', 'PRICE_HTL', 'PRICE_4', 'PRICE_FTL'];

/** The level 2990's ordinary fabrics sell at, where a usual price is kept (2990
 *  owner 2026-12-25). Nothing chosen yet sells at it too. */
export const ORDINARY_SOFA_TIER = 'PRICE_2' as const;

/** A bedframe's prices at the levels besides Price 2, whose prices are the
 *  product's own `sell_price_sen` and `pwp_price_sen`. */
export type PosTierPrices = Partial<Record<SofaPriceTier, { sellingPriceSen?: number | null; pwpPriceSen?: number | null }>>;

/** What a bedframe sells at in a fabric of one level, SEN (2990 owner 2026-12-27). Each
 *  level has only its own prices: no selling price (0) = not sold in that fabric,
 *  no PWP price (0) = no voucher on it there. */
export const bedframePriceAt = (
  product: { sell_price_sen?: number | null; pwp_price_sen?: number | null; pos_tier_prices?: PosTierPrices | null } | null | undefined,
  tier: SofaPriceTier,
): { sellSen: number; pwpSen: number } => {
  const at = tier === ORDINARY_SOFA_TIER
    ? { sellingPriceSen: product?.sell_price_sen, pwpPriceSen: product?.pwp_price_sen }
    : product?.pos_tier_prices?.[tier];
  const sen = (v: number | null | undefined): number => Math.max(0, Math.round(Number(v ?? 0)) || 0);
  return { sellSen: sen(at?.sellingPriceSen), pwpSen: sen(at?.pwpPriceSen) };
};

/** A combo's ordered slots. Each slot is an OR-set of module codes. */
export type ComboSlots = string[][];

/** Sofa Accessory Models and quantities included in a combo's selling price. */
export interface SofaComboAccessory {
  modelId: string;
  qty: number;
}

/** A physical accessory on the build. Prices are live catalogue prices in sen. */
export interface SofaPricedAccessory {
  id: string;
  modelId: string;
  cellId: string;
  priceSen: number;
}

export interface ComboBuildArgs {
  modules: string[];
  cellIds?: string[];
  accessories?: Array<Pick<SofaPricedAccessory, 'id' | 'modelId' | 'cellId'>>;
}

/** One tier's prices on a combo, per seat height. */
export interface SofaComboTierPrice {
  pricesByHeight: Record<string, number | null>;
  pwpPricesByHeight?: Record<string, number | null>;
}

/** A combo's prices for fabrics of other tiers than its own `tier`. */
export type SofaComboTierPrices = Partial<Record<SofaPriceTier, SofaComboTierPrice>>;

export interface SofaComboRow {
  id: string;
  baseModel: string;
  modules: ComboSlots;
  accessories?: SofaComboAccessory[];
  tier: SofaPriceTier | null;
  customerId: string | null;
  pricesByHeight: Record<string, number | null>;
  /** PWP (换购) selling price per height (Phase 2). When a build matches this
   *  combo AND the line redeems a valid PWP code, the engine charges this
   *  instead of `pricesByHeight`. Optional: only the selling path carries it. */
  pwpPricesByHeight?: Record<string, number | null>;
  /** The same combo's prices at other fabric tiers (2990 owner 2026-12-25): one
   *  row, one id, whatever the fabric — vouchers, free gifts and delivery rules
   *  name a combo by its id. Absent = `tier` is the only tier it is priced at. */
  tierPrices?: SofaComboTierPrices;
  label?: string | null;
  effectiveFrom: string;
  createdAt?: string;
  deletedAt?: string | null;
  defaultFreeGifts?: unknown;
}

export interface PickComboArgs {
  baseModel: string;
  modules: string[];
  cellIds?: string[];
  accessories?: SofaPricedAccessory[];
  customerId: string | null;
  tier: SofaPriceTier;
  height: string;
  asOf?: string;
}

/** Merge a combo's SELLING prices over its COST prices, per height. The result
 *  is what the app charges (the engine's `pricesByHeight`): a set selling entry
 *  wins; a missing/null selling entry falls back to the cost entry for that
 *  height. Pure — POS and server both call it so the engine input is identical.
 *  (Mirrors the module `sell_price_sen ?? base_price_sen` repoint — combos were
 *  the cost-sell-split's one exception; Chairman 2026-05-31.) */
export const comboChargedPrices = (
  selling: Record<string, number | null> | null | undefined,
  cost: Record<string, number | null> | null | undefined,
): Record<string, number | null> => {
  const out: Record<string, number | null> = { ...(cost ?? {}) };
  for (const [height, v] of Object.entries(selling ?? {})) {
    if (v !== null && v !== undefined) out[height] = v;
  }
  return out;
};

/** A combo of compartments in different seat sizes (2990 owner 2026-12-31) keeps its price
 *  under those sizes, one per slot in the slots' own order: "36_32" on 1B + L is
 *  1B 36" with L 32". A height alone is every slot at that size, as ever. */
export const mixedSizeKey = (sizes: readonly string[]): string => (new Set(sizes).size === 1 ? sizes[0]! : sizes.join('_'));

/** The seat size of each slot in such a key; null for a plain height. */
export const mixedSizesOf = (key: string): string[] | null => (key.includes('_') ? key.split('_') : null);

/** A compartment told apart by its seat size, to match a sofa of several sizes. */
export const sizedCode = (code: string, size: string): string => `${code}@${size}`;

/** The combos as a sofa of several seat sizes can match them: a row for every key
 *  priced, its slots naming the size, and that price at `height`. Match them against
 *  `sizedCode` modules. */
export const combosBySize = (rows: readonly SofaComboRow[], height: string): SofaComboRow[] => rows.flatMap((row) => {
  const slots = normalizeComboModules(row.modules);
  return Object.keys(row.pricesByHeight ?? {}).flatMap((key) => {
    const sizes = mixedSizesOf(key) ?? slots.map(() => key);
    if (sizes.length !== slots.length) return [];
    return [{
      ...row, modules: slots.map((slot, j) => slot.map((code) => sizedCode(code, sizes[j]!))),
      pricesByHeight: { [height]: row.pricesByHeight[key] ?? null },
    }];
  });
});

/** The combos sold at one level, each carrying that level's prices as its own. One
 *  not priced at the level does not exist there (2990 owner 2026-12-27): no other
 *  level's price stands in for it. `tier` null = combos not priced by fabric, which
 *  are kept at Price 1. */
export const combosAtTier = (
  rows: readonly SofaComboRow[],
  tier: SofaPriceTier | null,
): SofaComboRow[] => rows.flatMap((r) => {
  if (r.tier === null || r.tier === (tier ?? 'PRICE_1')) return [r];
  const own = tier && r.tierPrices?.[tier];
  return own ? [{ ...r, tier, pricesByHeight: own.pricesByHeight, pwpPricesByHeight: own.pwpPricesByHeight }] : [];
});

/** The combo as a redeemed PWP voucher sells it: at every tier and height, the
 *  PWP price where one is set, else the normal price. */
export const comboAtPwpPrices = (row: SofaComboRow): SofaComboRow => {
  const redeemed = <T extends SofaComboTierPrice>(at: T): T =>
    ({ ...at, pricesByHeight: comboChargedPrices(at.pwpPricesByHeight, at.pricesByHeight) });
  const tierPrices: SofaComboTierPrices = {};
  for (const tier of SOFA_PRICE_TIERS) {
    const at = row.tierPrices?.[tier];
    if (at) tierPrices[tier] = redeemed(at);
  }
  return { ...redeemed(row), ...(row.tierPrices ? { tierPrices } : {}) };
};

/**
 * Coerce raw combo `modules` into the canonical `string[][]` slot shape.
 *
 * Accepts:
 *   · `string[][]` — already slots; trims + sorts codes within each slot,
 *     drops empty slots.
 *   · `string[]`   — LEGACY flat form (pre-OR-set). Each code becomes its
 *     own singleton slot `['X'] → [['X']]`. This lets pre-migration data and
 *     old callers keep working.
 *
 * Codes within a slot are sorted so two equivalent OR-sets compare equal.
 * Slots are NOT reordered here — slot order is positional/display only;
 * matching is order-independent regardless. For stable storage + tuple
 * equality (the history drawer), use `comboSlotsKey`.
 */
export function normalizeComboModules(
  raw: readonly (string | readonly string[])[] | readonly string[],
): ComboSlots {
  const out: ComboSlots = [];
  for (const entry of raw as readonly (string | readonly string[])[]) {
    if (Array.isArray(entry)) {
      const slot = [...entry]
        .map((s) => String(s).trim())
        .filter(Boolean)
        .sort();
      if (slot.length > 0) out.push(slot);
    } else {
      const code = String(entry).trim();
      if (code) out.push([code]);
    }
  }
  return out;
}

/**
 * True when a combo is ONE slot that lists several codes, e.g.
 * `[["2A(LHF)","2A(RHF)","L(LHF)","L(RHF)"]]`. Codes in a slot are
 * alternatives for a single piece, so such a combo can only ever cover one
 * piece of an order. Every one found in production (2026-11-17) carried the
 * price of a whole set, which costing then charged to that single piece while
 * the order's other pieces still added their own cost. A set needs one slot
 * per piece; a single code in a single slot (`[["1S(P)"]]`) is a whole unit
 * and stays valid.
 */
export function isOnePieceSetCombo(
  raw: readonly (string | readonly string[])[] | readonly string[],
): boolean {
  const slots = normalizeComboModules(raw);
  return slots.length === 1 && new Set(slots[0]).size > 1;
}

/** What a combo write says when it is refused for {@link isOnePieceSetCombo}. */
export const ONE_PIECE_SET_COMBO_MESSAGE =
  'Each piece of the set needs its own slot. One slot listing several codes would charge the whole set price to a single piece.';

/**
 * Storage canonical form (mirrors HOOKKA's `canonicalSizes` in
 * src/api/routes/sofa-combos.ts). Applied on SAVE (API) so two equivalent
 * combos persist byte-identical `modules` JSON and therefore hash to the same
 * scope key:
 *   · accepts legacy flat `string[]` (each code → its own singleton slot),
 *   · trims + de-dupes codes within each slot, drops empty slots,
 *   · SORTS codes within each slot,
 *   · SORTS the slots by their first element.
 *
 * Returns `null` when nothing usable remains (empty input → no combo), so the
 * API can reject the payload exactly like HOOKKA does.
 *
 * NOTE: this DOES reorder slots (unlike `normalizeComboModules`, which keeps
 * slot order positional). HOOKKA stores the sorted form and renders from it;
 * matching is order-independent regardless, so sorting only affects the stable
 * on-disk JSON used for de-dupe + hashing.
 */
export function canonicalizeComboModulesForStorage(
  input: unknown,
): ComboSlots | null {
  if (!Array.isArray(input)) return null;
  const groups: unknown[] =
    input.length > 0 && typeof input[0] === 'string'
      ? input.map((v) => [v])
      : input;
  const cleaned: ComboSlots = [];
  for (const g of groups) {
    if (!Array.isArray(g)) return null;
    const inner: string[] = [];
    for (const v of g) {
      if (typeof v !== 'string') return null;
      const t = v.trim();
      if (!t) continue;
      if (!inner.includes(t)) inner.push(t);
    }
    if (inner.length === 0) continue;
    cleaned.push(inner.slice().sort());
  }
  if (cleaned.length === 0) return null;
  cleaned.sort((a, b) => a[0]!.localeCompare(b[0]!));
  return cleaned;
}

/**
 * Like `canonicalizeComboModulesForStorage`, but PRESERVES slot ORDER.
 *
 * A Quick Pick is a spatial LAYOUT — the slot order IS the left-to-right
 * on-screen position the staff built, and the client re-lays it in that order
 * (`cellsFromComboModules`). The combo form alphabetically SORTS the slots (fine
 * for a Combo, whose matching is order-independent), which would move e.g. a
 * middle Console to the end — so the saved pick renders differently from what
 * was built. Same validation + flat→slot wrap + per-slot trim/de-dupe as the
 * combo form; just no slot sort.
 */
export function canonicalizeLayoutModulesForStorage(
  input: unknown,
): ComboSlots | null {
  if (!Array.isArray(input)) return null;
  const groups: unknown[] =
    input.length > 0 && typeof input[0] === 'string'
      ? input.map((v) => [v])
      : input;
  const cleaned: ComboSlots = [];
  for (const g of groups) {
    if (!Array.isArray(g)) return null;
    const inner: string[] = [];
    for (const v of g) {
      if (typeof v !== 'string') return null;
      const t = v.trim();
      if (!t) continue;
      if (!inner.includes(t)) inner.push(t);
    }
    if (inner.length === 0) continue;
    cleaned.push(inner);
  }
  if (cleaned.length === 0) return null;
  return cleaned;
}

/**
 * Order-independent canonical key for a combo's slot-set. Sorts the codes in
 * each slot, then sorts the slots themselves, then JSON-stringifies. Two
 * combos with the same slots in any order produce the same key — used to
 * group history rows + dedupe active rows.
 */
export function comboSlotsKey(raw: readonly (string | readonly string[])[]): string {
  const slots = normalizeComboModules(raw)
    .map((slot) => [...slot].sort())
    .sort((a, b) => (a.join('') < b.join('') ? -1 : a.join('') > b.join('') ? 1 : 0));
  return JSON.stringify(slots);
}

/** Validate and aggregate quantities, preserving a stable Model-id identity.
 * Malformed requirements return null: silently dropping one would sell an
 * incomplete package at its inclusive price. */
export function normalizeComboAccessories(input: unknown): SofaComboAccessory[] | null {
  if (input == null) return [];
  if (!Array.isArray(input)) return null;
  const quantities = new Map<string, number>();
  for (const value of input) {
    if (!value || typeof value !== 'object') return null;
    const { modelId, qty } = value as Partial<SofaComboAccessory>;
    if (typeof modelId !== 'string' || !modelId.trim()
      || !Number.isSafeInteger(qty) || (qty as number) <= 0) return null;
    const id = modelId.trim();
    const total = (quantities.get(id) ?? 0) + (qty as number);
    if (!Number.isSafeInteger(total)) return null;
    quantities.set(id, total);
  }
  return [...quantities].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([modelId, qty]) => ({ modelId, qty }));
}

export function comboAccessoriesKey(input?: readonly SofaComboAccessory[] | null): string {
  return JSON.stringify(normalizeComboAccessories(input));
}

function slotsEqual(
  a: readonly (string | readonly string[])[],
  b: readonly (string | readonly string[])[],
): boolean {
  return comboSlotsKey(a) === comboSlotsKey(b);
}

/**
 * Find an existing combo whose (baseModel, slot-set) matches `slots`, ignoring
 * slot + intra-slot order (comboSlotsKey). Soft-deleted rows are skipped.
 *
 * Used by BOTH POS create paths (Combo Pricing "New combo" + the in-configurator
 * "Create Combo") to BLOCK adding a duplicate: the combo table is append-only, so
 * re-adding the same module-set silently makes a new effective ROW (a version),
 * which reads as a confusing "duplicate". This lets the UI warn + stop instead,
 * and steer the user to edit the existing combo. Returns the first match or null.
 *
 * Tier is intentionally NOT part of the identity here — every combo runs at the
 * single base tier (Chairman 2026-06-02), so (baseModel, slots) is the key.
 */
export function findDuplicateCombo<
  T extends {
    baseModel: string;
    modules: readonly (string | readonly string[])[];
    accessories?: readonly SofaComboAccessory[];
    deletedAt?: string | null;
  },
>(
  baseModel: string,
  slots: readonly (string | readonly string[])[],
  existing: readonly T[],
  accessories?: readonly SofaComboAccessory[],
): T | null {
  const target = comboSlotsKey(slots);
  const targetAccessories = normalizeComboAccessories(accessories);
  if (!targetAccessories) return null;
  const accessoriesKey = comboAccessoriesKey(targetAccessories);
  for (const c of existing) {
    if (c.deletedAt) continue;
    if (c.baseModel !== baseModel) continue;
    if (comboSlotsKey(c.modules) === target && comboAccessoriesKey(c.accessories) === accessoriesKey) return c;
  }
  return null;
}

/**
 * SUBSET / group-coverage match (HOOKKA `findComboSubset` 1:1): can every
 * combo SLOT be covered by a DISTINCT built module whose code is in that
 * slot's OR-set?
 *
 * Returns the matched SUBSET as the sorted list of BUILT-module indices that
 * were consumed (one per slot), or `null` when at least one slot can't be
 * filled. The returned subset has exactly `slots.length` entries; any built
 * module NOT in the subset is an "extra" that the caller prices at full
 * master price — the combo never bleeds into extras. The built module count
 * may exceed the slot count.
 *
 * Implementation note: HOOKKA's reference uses a simple greedy first-match
 * (one slot at a time, consuming the first remaining line in the slot's set).
 * Greedy is correct when slots are processed in increasing order of how many
 * built modules can fill them, but overlapping OR-sets can defeat a naive
 * left-to-right greedy (e.g. slots [{X,Y},{X}] against built [X,Y] — grabbing
 * X for the first slot strands the second). To guarantee the observable
 * HOOKKA result (a slot is coverable ⇒ it gets covered) we use Kuhn's
 * augmenting-path bipartite matching, which finds a maximum assignment and
 * therefore covers every slot whenever any assignment exists. n ≤ ~8 slots in
 * practice, so the O(V·E) cost is trivial. Allowing extras is the only change
 * from the old exact-count matcher: we no longer require
 * built.length === slots.length.
 */
export function matchComboSubset(
  built: readonly string[],
  rawSlots: readonly (string | readonly string[])[],
): number[] | null {
  const slots = normalizeComboModules(rawSlots);
  const mods = built.map((m) => m.trim());
  if (slots.length === 0) return null;
  if (mods.length < slots.length) return null;

  const slotSets = slots.map((s) => new Set(s));
  const slotCanTake: number[][] = slots.map((_, j) =>
    mods.map((_m, i) => i).filter((i) => mods[i] !== '' && slotSets[j]!.has(mods[i]!)),
  );

  if (slotCanTake.some((opts) => opts.length === 0)) return null;

  const modToSlot = new Array<number>(mods.length).fill(-1);
  const assignSlot = (j: number, seen: boolean[]): boolean => {
    for (const i of slotCanTake[j]!) {
      if (seen[i]) continue;
      seen[i] = true;
      if (modToSlot[i] === -1 || assignSlot(modToSlot[i]!, seen)) {
        modToSlot[i] = j;
        return true;
      }
    }
    return false;
  };

  for (let j = 0; j < slots.length; j++) {
    if (!assignSlot(j, new Array<boolean>(mods.length).fill(false))) {
      return null;
    }
  }

  const subset: number[] = [];
  for (let i = 0; i < mods.length; i++) if (modToSlot[i] !== -1) subset.push(i);
  subset.sort((a, b) => a - b);
  return subset;
}

import { todayMyt } from '../lib/my-time';

const todayIso = (): string => todayMyt();

/** Result of a successful subset combo match. */
export interface ComboMatch {
  row: SofaComboRow;
  comboPriceSen: number;
  matchedIndices: number[];
  matchedAccessoryIds: string[];
}

/** Every way the built modules cover the slots with the one at `index` among them, for a
 *  second combo that covers what the first leaves with no price (2990 owner 2026-12-27).
 *  `alike`: modules of one code are the same choice (nothing is attached to them). */
function comboSubsetsWith(built: string[], slots: ComboSlots, index: number, alike: boolean): number[][] {
  const found = new Map<string, number[]>();
  const take = (used: number[]): void => {
    const slot = slots.at(used.length);
    if (!slot) {
      const subset = [...used].sort((a, b) => a - b);
      if (used.includes(index)) found.set(subset.join(), subset);
      return;
    }
    const free = built.flatMap((code, i) => (code !== '' && slot.includes(code) && !used.includes(i) ? [i] : []));
    const picks = alike ? [...new Set(free.map((i) => built[i]!))].map((code) => (code === built[index] && free.includes(index) ? index : free.find((i) => built[i] === code)!)) : free;
    for (const i of picks) take([...used, i]);
  };
  take([]);
  return [...found.values()];
}

function comboPiecesOn(subset: number[], requirements: SofaComboAccessory[], args: ComboBuildArgs): string[] | null {
  const cells = new Set(subset.map((i) => args.cellIds?.[i]).filter(Boolean));
  const remaining = new Map(requirements.map((a) => [a.modelId, a.qty]));
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const p of args.accessories ?? []) {
    if (!p.id || seen.has(p.id)) continue;
    seen.add(p.id);
    const needed = remaining.get(p.modelId) ?? 0;
    if (!cells.has(p.cellId) || needed === 0) continue;
    remaining.set(p.modelId, needed - 1);
    ids.push(p.id);
  }
  return [...remaining.values()].every((qty) => qty === 0) ? ids : null;
}

function matchComboComposition(
  built: string[],
  slots: ComboSlots,
  requirements: SofaComboAccessory[],
  args: ComboBuildArgs,
): { subset: number[]; accessoryIds: string[] } | null {
  const first = matchComboSubset(built, slots);
  if (!first) return null;
  if (requirements.length === 0) return { subset: first, accessoryIds: [] };
  if (!args.cellIds || args.cellIds.length !== built.length) return null;

  const piecesFor = (subset: number[]): string[] | null => comboPiecesOn(subset, requirements, args);
  const firstPieces = piecesFor(first);
  if (firstPieces) return { subset: first, accessoryIds: firstPieces };

  const allowed = new Set(slots.flat());
  const eligible = built.flatMap((code, i) => allowed.has(code) ? [i] : []);
  if (!piecesFor(eligible)) return null;
  const selected: number[] = [];
  const visit = (start: number): { subset: number[]; accessoryIds: string[] } | null => {
    if (selected.length === slots.length) {
      if (!matchComboSubset(selected.map((i) => built[i]!), slots)) return null;
      const accessoryIds = piecesFor(selected);
      return accessoryIds ? { subset: [...selected], accessoryIds } : null;
    }
    const needed = slots.length - selected.length;
    for (let i = start; i <= eligible.length - needed; i++) {
      selected.push(eligible[i]!);
      const match = visit(i + 1);
      selected.pop();
      if (match) return match;
    }
    return null;
  };
  return visit(0);
}

/** Composition-only match for vouchers and eligibility. Prices, dates and
 * scope are handled by the caller; required accessories are never optional. */
export function matchComboBuild(
  args: ComboBuildArgs,
  row: Pick<SofaComboRow, 'modules' | 'accessories'>,
): { matchedIndices: number[]; matchedAccessoryIds: string[] } | null {
  const requirements = normalizeComboAccessories(row.accessories);
  if (!requirements) return null;
  const match = matchComboComposition(args.modules.map((m) => m.trim()), normalizeComboModules(row.modules), requirements, args);
  return match ? { matchedIndices: match.subset, matchedAccessoryIds: match.accessoryIds } : null;
}

/**
 * Pick the best-matching combo for the given (built modules, baseModel, tier,
 * customer, height) tuple AND return the matched subset, mirroring HOOKKA's
 * `comboMatches` memo + scope ranking (src/pages/sales/create.tsx ~L1328).
 *
 * Ranking (high → low), exactly like HOOKKA's `priorityOf`:
 *   customer+tier > customer+ANY(null) > company+tier > company+ANY(null),
 *   newest effectiveFrom, then newest createdAt, then id as tie-breaks.
 *
 * Returns `null` when no combo's slots can be covered by the built modules or
 * the winner has no price for `height`. Does NOT apply the cheaper-only guard
 * (`subsetSum − comboTotal > 0`) — that needs the caller's per-module
 * à-la-carte prices, so the caller (groupPrice) decides whether to actually
 * use the combo. Extras (built modules outside `matchedIndices`) always price
 * at full master price.
 *
 * @param rows  Pre-fetched combo rows. Caller should filter by baseModel
 *              server-side for performance; this function re-filters
 *              defensively.
 */
export function pickComboMatch(
  args: PickComboArgs,
  rows: readonly SofaComboRow[],
): ComboMatch | null {
  return rankComboMatches(args, rows)[0] ?? null;
}

/** Every combo the built modules can complete, the one pickComboMatch takes first.
 *  `mustCover`: the index of a built module to include. Each way of including it is
 *  then a match of its own. */
export function rankComboMatches(
  args: PickComboArgs,
  rows: readonly SofaComboRow[],
  mustCover?: number,
): ComboMatch[] {
  const asOf = args.asOf ?? todayIso();
  const built = args.modules.map((m) => m.trim());

  const wildcardBaseModel = !args.baseModel;
  const candidates: Array<{ row: SofaComboRow; subset: number[]; accessoryIds: string[]; centi: number }> = [];
  for (const r of rows) {
    if (r.deletedAt) continue;
    if (!wildcardBaseModel && r.baseModel !== args.baseModel) continue;
    if (r.tier !== null && r.tier !== args.tier) continue;
    if (r.effectiveFrom > asOf) continue;
    const requirements = normalizeComboAccessories(r.accessories);
    if (!requirements) continue;
    const centi = r.pricesByHeight?.[args.height];
    if (typeof centi !== 'number') continue;
    const slots = normalizeComboModules(r.modules);
    if (mustCover == null) {
      const composition = matchComboComposition(built, slots, requirements, args);
      if (composition) candidates.push({ row: r, centi, ...composition });
      continue;
    }
    for (const subset of slots.length > 0 ? comboSubsetsWith(built, slots, mustCover, requirements.length === 0) : []) {
      const accessoryIds = comboPiecesOn(subset, requirements, args);
      if (accessoryIds) candidates.push({ row: r, centi, subset, accessoryIds });
    }
  }

  const priorityOf = (r: SofaComboRow): number => {
    const isCustomer = !!args.customerId && r.customerId === args.customerId;
    const tierMatch = r.tier === args.tier;
    if (isCustomer && tierMatch) return 4;
    if (isCustomer && r.tier === null) return 3;
    if (r.customerId === null && tierMatch) return 2;
    if (r.customerId === null && r.tier === null) return 1;
    return 0;
  };
  const desc = (a: string, b: string): number => (a < b ? 1 : a > b ? -1 : 0);
  return candidates
    .map((c) => ({ ...c, p: priorityOf(c.row) }))
    .filter((c) => c.p > 0)
    .sort((a, b) =>
      b.p - a.p ||
      b.accessoryIds.length - a.accessoryIds.length ||
      desc(a.row.effectiveFrom, b.row.effectiveFrom) ||
      desc(a.row.createdAt ?? '', b.row.createdAt ?? '') ||
      desc(a.row.id, b.row.id),
    )
    .map((c) => ({ row: c.row, comboPriceSen: c.centi, matchedIndices: c.subset, matchedAccessoryIds: c.accessoryIds }));
}

/**
 * The COST side's pick: a set's cost is the combo covering the most of its
 * pieces, so combos are tried from the most slots down and the first size that
 * matches wins; within a size, pickComboMatch's own scope and date order.
 * A newer combo for part of the set must not hide the set's own price: that is
 * how a 2A + L order took a corner set's price on its 2A alone and then added
 * the L on top (2990-SO-2610-057). A one-slot, several-code combo
 * ({@link isOnePieceSetCombo}) never prices cost.
 */
export function pickCostComboMatch(
  args: PickComboArgs,
  rows: readonly SofaComboRow[],
): ComboMatch | null {
  const bySize = new Map<number, SofaComboRow[]>();
  for (const r of rows) {
    if (isOnePieceSetCombo(r.modules)) continue;
    const size = normalizeComboModules(r.modules).length;
    const list = bySize.get(size) ?? [];
    list.push(r);
    bySize.set(size, list);
  }
  for (const size of [...bySize.keys()].sort((a, b) => b - a)) {
    const match = pickComboMatch(args, bySize.get(size) ?? []);
    if (match) return match;
  }
  return null;
}

/**
 * Back-compat thin wrapper around {@link pickComboMatch}: returns just the
 * winning combo's centi price for the height (or null). Subset-unaware callers
 * (e.g. server anti-tamper decision) use this to learn the combo total; the
 * cheaper-only guard + extras pricing is applied by the caller.
 */
export function pickComboPrice(
  args: PickComboArgs,
  rows: readonly SofaComboRow[],
): number | null {
  return pickComboMatch(args, rows)?.comboPriceSen ?? null;
}

/** Split a sofa product code into its base model + module size code. A
 *  sectional module's code is `<MODEL>-<MODULE>(<ORIENT>)`, e.g.
 *  `BOOQIT-1A(LHF)` → base `BOOQIT`, size `1A(LHF)` — the parens form IS the
 *  one canonical compartment vocabulary combos are stored in (2026-06-04).
 *  A simple seat-count sofa like `BLATT-2S` → base `BLATT`, size `2S` (no
 *  orientation → never matches a combo slot).
 *  Shared by the PO cost path (mfg-purchase-orders) + the SO cost rollup. */
export function splitSofaCode(itemCode: string): { baseModel: string; sizeCode: string } {
  const i = itemCode.indexOf('-');
  if (i < 0) return { baseModel: itemCode, sizeCode: '' };
  return {
    baseModel: itemCode.slice(0, i),
    sizeCode: itemCode.slice(i + 1),
  };
}

/** A sofa line's seat-height key for combo lookup (combos are priced per
 *  height). Mirrors the sales-side `v.depth ?? v.seatHeight`. */
export function sofaHeightKey(variants: unknown): string {
  if (!variants || typeof variants !== 'object') return '';
  const v = variants as Record<string, unknown>;
  return String(v.depth ?? v.seatHeight ?? '');
}

/**
 * Spread a combo's negotiated total across the matched lines, proportional to
 * each line's own base cost, rebalancing the rounding residual into the
 * highest-cost line so the returned values sum to EXACTLY `comboTotalSen`.
 *
 * This is the cost-side mirror of HOOKKA's sales-order combo redistribution
 * (src/pages/sales/create.tsx — `ratio = comboTotal / groupSum` per line, then
 * push the rounding residual into the highest line). A sofa is bought as a set
 * of per-module lines; when those modules match a supplier combo we don't flat-
 * replace, we re-spread the combo total back across the matched lines so every
 * PO line keeps a sensible per-unit cost and the set still sums to the combo
 * price. Lines OUTSIDE the matched subset ("extras") are not passed in here —
 * they keep their full per-module cost.
 *
 * @param baseCostsSen  per-line base cost (already × qty if you spread totals,
 *                        or per-unit if per-unit — the function is unit-agnostic;
 *                        it preserves whatever scale you pass and the sum lands
 *                        on comboTotalSen). Pass LINE TOTALS for parity with
 *                        HOOKKA.
 * @returns new per-line values, same length/order, summing to comboTotalSen.
 *          When the base costs sum to 0 (no signal to weight by) the total is
 *          split as evenly as possible. Pure — safe in Workers + React.
 */
export function spreadComboTotal(
  baseCostsSen: readonly number[],
  comboTotalSen: number,
): number[] {
  const n = baseCostsSen.length;
  if (n === 0) return [];
  const total = Math.max(0, Math.round(comboTotalSen));
  const sum = baseCostsSen.reduce((s, c) => s + Math.max(0, c), 0);

  let out: number[];
  if (sum <= 0) {
    const each = Math.floor(total / n);
    out = baseCostsSen.map(() => each);
  } else {
    const ratio = total / sum;
    out = baseCostsSen.map((c) => Math.max(0, Math.floor(Math.max(0, c) * ratio)));
  }

  const newSum = out.reduce((s, c) => s + c, 0);
  const residual = total - newSum;
  if (residual !== 0) {
    let target = 0;
    for (let i = 1; i < n; i++) {
      if ((baseCostsSen[i] ?? 0) > (baseCostsSen[target] ?? 0)) target = i;
    }
    out[target] = Math.max(0, (out[target] ?? 0) + residual);
  }
  return out;
}

/**
 * Auto-build a human-readable combo label from a slot-set, matching HOOKKA's
 * renderer 1:1 (src/pages/maintenance/sofa-combos.tsx `renderComponentSizes`):
 * OR-alternatives within a slot are joined with `" / "`, slots are joined with
 * `" + "`. Module codes render verbatim — they already ARE the canonical
 * parens form. Example:
 *   [ ['2A(LHF)','2A(RHF)'], ['L(LHF)','L(RHF)'] ]
 *   → "2A(LHF) / 2A(RHF) + L(LHF) / L(RHF)"
 * A singleton slot is just the bare code:
 *   [ ['2NA'] ] → "2NA"
 *
 * Also accepts the legacy flat `string[]` (each code = singleton slot).
 */
export function buildComboLabel(
  raw: readonly (string | readonly string[])[],
): string {
  const slots = normalizeComboModules(raw);
  return slots
    .map((slot) => slot.join(' / '))
    .join(' + ');
}
