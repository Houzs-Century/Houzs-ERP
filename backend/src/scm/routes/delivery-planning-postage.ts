import { Hono, type Context } from 'hono';
import type { Env, Variables } from '../env';
import { resolveDeliveryScope } from '../lib/deliveryScope';
import { postagePlanningRows } from '../lib/postage-planning-rows';
import { requirePostageOn } from '../lib/postage-switch';
import { readFailure } from '../lib/read-failure';
import { supabaseAuth } from '../middleware/auth';

/** GET /delivery-planning/postage: the orders of the Postage Planning tab. A driver or helper sees their own lorry jobs only, so none of these. */
export async function postagePlanningHandler(c: Context<{ Bindings: Env; Variables: Variables }>) {
  const scope = await resolveDeliveryScope(c.get('supabase'), c.get('houzsUser'));
  if (scope.mode !== 'all') return c.json({ rows: [], regions: [] });
  const result = await postagePlanningRows(c);
  if ('err' in result) return c.json(readFailure(result.stage, result.err), 500);
  return c.json(result.ok);
}

export const deliveryPlanningPostage = new Hono<{ Bindings: Env; Variables: Variables }>();
deliveryPlanningPostage.use('*', supabaseAuth);
deliveryPlanningPostage.get('/postage', requirePostageOn, postagePlanningHandler);
