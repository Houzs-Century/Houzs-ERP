// owner 2026-12-15: an upgrade price can start on a later day. EXTERNAL CLIENT: the 2990 POS
// (Products > Fabric Pricing and Special add-ons) writes here; a price that starts now is saved
// on its own route (/fabric-tier-addon, /fabric-library, /special-addons).
import { Hono } from 'hono';
import { z } from 'zod';
import { supabaseAuth } from '../middleware/auth';
import { canWriteScmConfig } from '../lib/houzs-perms';
import { NOT_THIS_COMPANY, requireActiveCompanyId, scopeToCompanyId } from '../lib/companyScope';
import { todayMyt } from '../lib/my-time';
import { loadUpgradePrices, toColumns } from '../lib/upgrade-prices';
import { SELLING_TIERS } from './fabric-library';
import { compartmentPricesSchema, groupSchema } from './special-addons';
import type { Env, Variables } from '../env';

export const upgradePrices = new Hono<{ Bindings: Env; Variables: Variables }>();

upgradePrices.use('*', supabaseAuth);

upgradePrices.get('/', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  try {
    return c.json(await loadUpgradePrices(c.get('supabase'), co.companyId));
  } catch (e) {
    return c.json({ error: 'load_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
  }
});

const delta = z.number().int().nonnegative();
const tier = z.enum(SELLING_TIERS);
const ownPrice = z.object({ tier2Delta: delta.nullable(), tier3Delta: delta.nullable() });
const startsOn = z.string().date();

const scheduleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('amounts'), ref: z.literal(''), startsOn,
    changes: z.object({ sofaTier2Delta: delta, sofaTier3Delta: delta, bedframeTier2Delta: delta, bedframeTier3Delta: delta }).partial(),
  }),
  z.object({ kind: z.literal('series'), ref: z.string().min(1), startsOn, changes: z.object({ sofaTier: tier, bedframeTier: tier }).partial() }),
  z.object({ kind: z.literal('model'), ref: z.string().uuid(), startsOn, changes: ownPrice }),
  z.object({ kind: z.literal('compartment'), ref: z.string().min(1), startsOn, changes: ownPrice }),
  z.object({
    kind: z.literal('special'), ref: z.string().min(1), startsOn,
    changes: z.object({
      sellingPriceSen: z.number().int(), optionGroups: z.array(groupSchema), compartmentPrices: compartmentPricesSchema,
    }).partial(),
  }),
]);

upgradePrices.post('/', async (c) => {
  if (!canWriteScmConfig(c)) return c.json({ error: 'forbidden', reason: 'missing_scm_config_write' }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const parsed = scheduleSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'validation_failed', issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })) }, 400);
  }
  const change = parsed.data;
  // owner 2026-12-15: an order already dated, and the commission locked with it, keeps its price.
  if (change.startsOn <= todayMyt()) {
    return c.json({ error: 'start_date_not_later', reason: 'The start date has to be a later day than today.' }, 400);
  }
  const { data: known, error } = await c.get('supabase').rpc('fn_schedule_upgrade_price', {
    p_company: co.companyId, p_kind: change.kind, p_ref: change.ref, p_day: change.startsOn, p_changes: toColumns(change.changes),
  });
  if (error) return c.json({ error: 'schedule_failed', reason: error.message }, 500);
  if (!known) return c.json(NOT_THIS_COMPANY, 404);
  return c.json({ ok: true });
});

upgradePrices.delete('/:id', async (c) => {
  if (!canWriteScmConfig(c)) return c.json({ error: 'forbidden', reason: 'missing_scm_config_write' }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const { data, error } = await scopeToCompanyId(
    c.get('supabase').from('upgrade_price_changes').delete().eq('id', c.req.param('id')), co.companyId,
  ).is('applied_at', null).gt('starts_on', todayMyt()).select('id').maybeSingle();
  if (error) return c.json({ error: 'cancel_failed', reason: error.message }, 500);
  if (!data) return c.json({ error: 'not_waiting', reason: 'This change has already started, or someone cancelled it.' }, 409);
  return c.json({ ok: true });
});
