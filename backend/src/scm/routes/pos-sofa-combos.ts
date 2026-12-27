/* /pos-pools/sofa-combos — the 2990 POS's own selling combos (scm.pos_sofa_combos).
 *
 * EXTERNAL CLIENT: the 2990 POS (repo wenwei4046/2990s) — Products > Combo
 * Pricing, the configurator's "Save as combo", PWP / free-gift rule pickers.
 * Owner ruling 2026-09-26: Houzs's combos (sofa_combo_pricing) are Houzs's cost;
 * these are the POS's selling prices, the two sets may differ, and only the POS
 * writes these. Writes go through scm.pos_sofa_combo_insert / _retire (the DB
 * refuses any other writer) and are audited with the real caller.
 *
 *   GET    /pos-pools/sofa-combos          active combo per scope (sofaCombosPosHandler)
 *   GET    /pos-pools/sofa-combos/history  every version of one set, retired included,
 *                                          whatever tier it was kept under: the POS deletes
 *                                          a combo by retiring all of them
 *   POST   /pos-pools/sofa-combos          create
 *   PUT    /pos-pools/sofa-combos/:id      edit = append a new effective-dated version
 *   DELETE /pos-pools/sofa-combos/:id      retire
 *
 * Wire shape matches the admin /sofa-combos rows so the POS keeps one type;
 * pricesByHeight is always {} (there is no cost here). */

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { canWriteScmConfig } from '../lib/houzs-perms';
import { todayMyt } from '../lib/my-time';
import { requireActiveCompanyId } from '../lib/companyScope';
import { POS_COMBO_COLUMNS, mapComboTiers, posOwnsSellingCombos, type PosComboRow, type PosComboTierPrices } from '../lib/pos-sofa-combos';
import { ORDINARY_SOFA_TIER, SOFA_PRICE_TIERS, comboSlotsKey, parseDefaultFreeGifts, type SofaPriceTier } from '../shared';
import { onePieceSetRefusal, validateComboModules, validatePricesByHeight } from './sofa-combos';
import { validateComboAccessories, comboAccessoriesKey } from '../lib/sofa-saved-layout';

const TIERS = new Set(['PRICE_1', 'PRICE_2', 'PRICE_3']);

type AppContext = Context<{ Bindings: Env; Variables: Variables }>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function posComboToWire(r: PosComboRow) {
  return {
    id: r.id,
    baseModel: r.base_model,
    modules: r.modules,
    accessories: r.accessories ?? [],
    tier: r.tier,
    customerId: null,
    supplierId: null,
    pricesByHeight: {},
    sellingPricesByHeight: r.selling_prices_by_height ?? {},
    pwpPricesByHeight: r.pwp_prices_by_height ?? {},
    tierPrices: mapComboTiers(r.tier_prices, (sellingPricesByHeight, pwpPricesByHeight) => ({ sellingPricesByHeight, pwpPricesByHeight })),
    defaultFreeGifts: r.default_free_gifts ?? [],
    label: r.label,
    effectiveFrom: r.effective_from,
    deletedAt: r.deleted_at,
    notes: r.notes ?? '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
  };
}

function alsoUnderPrice1ForOlderPosBuilds(w: ReturnType<typeof posComboToWire>): ReturnType<typeof posComboToWire> {
  if (w.tier !== ORDINARY_SOFA_TIER) return w;
  const { sellingPricesByHeight, pwpPricesByHeight } = w;
  return { ...w, tier: 'PRICE_1', tierPrices: { ...w.tierPrices, [ORDINARY_SOFA_TIER]: { sellingPricesByHeight, pwpPricesByHeight } } };
}

type PosCompany = { ok: true; companyId: number } | { ok: false; res: Response };

async function posCompany(c: AppContext): Promise<PosCompany> {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return { ok: false, res: c.json(co.refusal, 409) };
  if (!(await posOwnsSellingCombos(c.get('supabase'), c))) {
    return { ok: false, res: c.json({ error: 'not_pos_combo_company', message: 'POS combos are kept for the 2990 company only.' }, 404) };
  }
  return { ok: true, companyId: co.companyId };
}

function writeGate(c: AppContext): Response | null {
  return canWriteScmConfig(c) ? null : c.json({ error: 'forbidden', reason: 'missing_scm_config_write' }, 403);
}

function actorOf(c: AppContext): { user_id: number | null; name: string | null; email: string | null } {
  const hu = c.get('houzsUser');
  return { user_id: hu?.id ?? null, name: hu?.name ?? hu?.email ?? null, email: hu?.email ?? null };
}

function rpcFailure(c: AppContext, error: { code?: string; message?: string }): Response {
  if (error.code === '42501') return c.json({ error: 'forbidden', reason: error.message }, 403);
  return c.json({ error: 'write_failed', reason: error.message }, 500);
}

/** The 2990 branch of GET /pos-pools/sofa-combos: the active row per scope
 *  (latest effective_from <= today, newest created_at on a tie). `ordinaryTier`
 *  is how a POS build says it knows the usual prices are at Price 2. */
export async function listPosCombos(c: AppContext, companyId: number): Promise<Response> {
  const baseModel = (c.req.query('baseModel') ?? '').trim();
  let q = c.get('supabase')
    .from('pos_sofa_combos')
    .select(POS_COMBO_COLUMNS)
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .order('base_model', { ascending: true })
    .order('effective_from', { ascending: false })
    .order('created_at', { ascending: false });
  if (baseModel) q = q.eq('base_model', baseModel);

  const { data, error } = await q;
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);

  const includeAccessories = c.req.query('includeAccessories') === '1';
  const toWire = c.req.query('ordinaryTier') === ORDINARY_SOFA_TIER
    ? posComboToWire
    : (r: PosComboRow) => alsoUnderPrice1ForOlderPosBuilds(posComboToWire(r));
  const today = todayMyt();
  const seen = new Set<string>();
  const rules: ReturnType<typeof posComboToWire>[] = [];
  for (const r of data as unknown as PosComboRow[]) {
    if (r.effective_from > today || (!includeAccessories && r.accessories?.length)) continue;
    const key = JSON.stringify([r.base_model, comboSlotsKey(r.modules), comboAccessoriesKey(r.accessories), r.tier]);
    if (seen.has(key)) continue;
    seen.add(key);
    rules.push(toWire(r));
  }
  return c.json({ rules });
}

export const posSofaCombosHistoryHandler = async (c: AppContext) => {
  const co = await posCompany(c);
  if (!co.ok) return co.res;

  const baseModel = (c.req.query('baseModel') ?? '').trim();
  const modulesRaw = c.req.query('modules');
  if (!baseModel) return c.json({ error: 'base_model_required' }, 400);
  if (!modulesRaw) return c.json({ error: 'modules_required' }, 400);

  let parsed: unknown;
  try {
    parsed = JSON.parse(modulesRaw);
  } catch {
    parsed = modulesRaw.split(',');
  }
  let accessoriesRaw: unknown = [];
  try { accessoriesRaw = JSON.parse(c.req.query('accessories') ?? '[]'); } catch { return c.json({ error: 'accessories_invalid' }, 400); }
  const accessories = validateComboAccessories(accessoriesRaw);
  if (!accessories) return c.json({ error: 'accessories_invalid' }, 400);
  const wantedAccessoriesKey = comboAccessoriesKey(accessories);
  const wantedKey = comboSlotsKey(Array.isArray(parsed) ? (parsed as (string | string[])[]) : modulesRaw.split(','));

  const { data, error } = await c.get('supabase')
    .from('pos_sofa_combos')
    .select(POS_COMBO_COLUMNS)
    .eq('company_id', co.companyId)
    .eq('base_model', baseModel)
    .order('effective_from', { ascending: false })
    .order('created_at', { ascending: false });
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  const rules = (data as unknown as PosComboRow[])
    .filter((r) => comboSlotsKey(r.modules) === wantedKey && comboAccessoriesKey(r.accessories) === wantedAccessoriesKey)
    .map(posComboToWire);
  return c.json({ rules });
};

type WriteBody = {
  baseModel?: string;
  modules?: unknown;
  accessories?: unknown;
  tier?: string | null;
  sellingPricesByHeight?: unknown;
  pwpPricesByHeight?: unknown;
  tierPrices?: unknown;
  defaultFreeGifts?: Array<{ giftProductId: string; qty: number; campaignName?: string | null }>;
  label?: string | null;
  effectiveFrom?: string;
  notes?: string | null;
};

async function readBody(c: AppContext): Promise<WriteBody | null> {
  try {
    return (await c.req.json()) as WriteBody;
  } catch {
    return null;
  }
}

const priced = (prices: Record<string, number | null> | null | undefined): boolean =>
  Object.values(prices ?? {}).some((v) => v !== null);

/** `tierPrices` as stored, or null when it is malformed. A combo's own tier is
 *  priced by sellingPricesByHeight; a tier left empty is not kept. */
export function validateTierPrices(raw: unknown, ownTier: string | null): PosComboTierPrices | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: PosComboTierPrices = {};
  for (const [key, value] of Object.entries(raw)) {
    const tier = SOFA_PRICE_TIERS.find((t) => t === key && t !== ownTier);
    const at = value as { sellingPricesByHeight?: unknown; pwpPricesByHeight?: unknown } | null;
    if (!tier || at === null || typeof at !== 'object') return null;
    const selling = validatePricesByHeight(at.sellingPricesByHeight ?? {});
    const pwp = validatePricesByHeight(at.pwpPricesByHeight ?? {});
    if (!selling || !pwp) return null;
    if (priced(selling) || priced(pwp)) out[tier] = { selling_prices_by_height: selling, pwp_prices_by_height: pwp };
  }
  return out;
}

/** A save from a POS page older than the two thick leather levels does not name them:
 *  what is stored there stays (2990 owner 2026-12-27). A page that knows them names
 *  every level, empty where it is blank. */
const keepUnnamedLeather = (raw: unknown, next: PosComboTierPrices, stored: PosComboTierPrices | null): PosComboTierPrices => {
  const kept = (['PRICE_HTL', 'PRICE_FTL'] as const).filter((tier) => !(tier in (raw as object)) && stored?.[tier]);
  return { ...next, ...Object.fromEntries(kept.map((tier) => [tier, stored?.[tier]])) };
};

const OLDER_POS_PAGE_MUST_REFRESH = 'Combo prices are now kept under Price 2. Refresh this page, then save again.';

const pricedAtSomeTier = (selling: Record<string, number | null>, tiers: PosComboTierPrices): boolean =>
  priced(selling) || Object.values(tiers).some((at) => priced(at.selling_prices_by_height));

async function insertVersion(c: AppContext, companyId: number, row: Record<string, unknown>): Promise<Response> {
  const { data, error } = await c.get('supabase').rpc('pos_sofa_combo_insert', {
    p_company_id: companyId,
    p_row: { ...row, created_by: c.get('user').id },
    p_actor: actorOf(c),
  });
  if (error) return rpcFailure(c, error);
  return c.json(posComboToWire(data as PosComboRow), 201);
}

export const posSofaCombosCreateHandler = async (c: AppContext) => {
  const denied = writeGate(c);
  if (denied) return denied;
  const co = await posCompany(c);
  if (!co.ok) return co.res;

  const body = await readBody(c);
  if (!body) return c.json({ error: 'invalid_json' }, 400);

  const baseModel = (body.baseModel ?? '').trim();
  if (!baseModel) return c.json({ error: 'base_model_required' }, 400);
  const modules = validateComboModules(body.modules);
  if (!modules) return c.json({ error: 'modules_required' }, 400);
  const shape = onePieceSetRefusal(modules);
  if (shape) return c.json(shape, 400);
  const accessories = validateComboAccessories(body.accessories);
  if (!accessories) return c.json({ error: 'accessories_invalid' }, 400);
  const tier = body.tier != null && TIERS.has(body.tier) ? body.tier : null;
  if (tier === 'PRICE_1') return c.json({ error: 'pos_page_out_of_date', message: OLDER_POS_PAGE_MUST_REFRESH }, 409);

  const selling = validatePricesByHeight(body.sellingPricesByHeight);
  if (!selling) return c.json({ error: 'selling_prices_by_height_invalid' }, 400);
  const tierPrices = body.tierPrices === undefined ? {} : validateTierPrices(body.tierPrices, tier);
  if (!tierPrices) return c.json({ error: 'tier_prices_invalid' }, 400);
  if (!pricedAtSomeTier(selling, tierPrices)) {
    return c.json({ error: 'selling_prices_all_null', message: 'At least one height needs a selling price' }, 400);
  }
  const pwp = body.pwpPricesByHeight === undefined ? {} : validatePricesByHeight(body.pwpPricesByHeight);
  if (!pwp) return c.json({ error: 'pwp_prices_by_height_invalid' }, 400);

  const effectiveFrom = (body.effectiveFrom ?? '').trim();
  if (!ISO_DATE.test(effectiveFrom)) return c.json({ error: 'effective_from_required', message: 'YYYY-MM-DD' }, 400);

  return insertVersion(c, co.companyId, {
    base_model: baseModel,
    modules,
    accessories,
    tier,
    selling_prices_by_height: selling,
    pwp_prices_by_height: pwp,
    tier_prices: tierPrices,
    default_free_gifts: Array.isArray(body.defaultFreeGifts) ? parseDefaultFreeGifts(body.defaultFreeGifts) : [],
    label: body.label ?? null,
    effective_from: effectiveFrom,
    notes: body.notes ?? null,
  });
};

export const posSofaCombosEditHandler = async (c: AppContext) => {
  const denied = writeGate(c);
  if (denied) return denied;
  const co = await posCompany(c);
  if (!co.ok) return co.res;

  const { data: orig, error: findErr } = await c.get('supabase')
    .from('pos_sofa_combos')
    .select(POS_COMBO_COLUMNS)
    .eq('company_id', co.companyId)
    .eq('id', c.req.param('id'))
    .maybeSingle();
  if (findErr) return c.json({ error: 'load_failed', reason: findErr.message }, 500);
  if (!orig) return c.json({ error: 'not_found' }, 404);
  const o = orig as unknown as PosComboRow;
  const shape = onePieceSetRefusal(o.modules);
  if (shape) return c.json(shape, 400);

  const body = await readBody(c);
  if (!body) return c.json({ error: 'invalid_json' }, 400);

  const selling = body.sellingPricesByHeight === undefined
    ? (o.selling_prices_by_height ?? {})
    : validatePricesByHeight(body.sellingPricesByHeight);
  if (!selling) return c.json({ error: 'selling_prices_by_height_invalid' }, 400);
  const sentTierPrices = body.tierPrices === undefined ? (o.tier_prices ?? {}) : validateTierPrices(body.tierPrices, o.tier);
  if (!sentTierPrices) return c.json({ error: 'tier_prices_invalid', message: OLDER_POS_PAGE_MUST_REFRESH }, 400);
  const tierPrices = body.tierPrices === undefined ? sentTierPrices : keepUnnamedLeather(body.tierPrices, sentTierPrices, o.tier_prices);
  if (!pricedAtSomeTier(selling, tierPrices)) {
    return c.json({ error: 'selling_prices_all_null', message: 'At least one height needs a selling price' }, 400);
  }
  const pwp = body.pwpPricesByHeight === undefined
    ? (o.pwp_prices_by_height ?? {})
    : validatePricesByHeight(body.pwpPricesByHeight);
  if (!pwp) return c.json({ error: 'pwp_prices_by_height_invalid' }, 400);

  const effectiveFrom = (body.effectiveFrom ?? '').trim();
  if (!ISO_DATE.test(effectiveFrom)) return c.json({ error: 'effective_from_required', message: 'YYYY-MM-DD' }, 400);

  return insertVersion(c, co.companyId, {
    base_model: o.base_model,
    modules: o.modules,
    accessories: o.accessories ?? [],
    tier: o.tier,
    selling_prices_by_height: selling,
    pwp_prices_by_height: pwp,
    tier_prices: tierPrices,
    default_free_gifts: Array.isArray(body.defaultFreeGifts)
      ? parseDefaultFreeGifts(body.defaultFreeGifts)
      : (o.default_free_gifts ?? []),
    label: body.label ?? null,
    effective_from: effectiveFrom,
    notes: body.notes ?? null,
  });
};

export const posSofaCombosRetireHandler = async (c: AppContext) => {
  const denied = writeGate(c);
  if (denied) return denied;
  const co = await posCompany(c);
  if (!co.ok) return co.res;

  const { data, error } = await c.get('supabase').rpc('pos_sofa_combo_retire', {
    p_company_id: co.companyId,
    p_id: c.req.param('id'),
    p_actor: actorOf(c),
  });
  if (error) return rpcFailure(c, error);
  if (data !== true) return c.json({ error: 'not_found' }, 404);
  return c.body(null, 204);
};
