import { Hono, type Context } from 'hono';
import { getSql, resolveDatabaseUrl } from '../../db/pg';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId } from '../lib/companyScope';
import { canViewAllSales } from '../lib/houzs-perms';
import { docsInPostagePlanning } from '../lib/postage-planning-rows';
import { postageReadySos } from '../lib/postage-ready-sos';
import { requirePostageOn } from '../lib/postage-switch';
import { resolveSalesScopeIds } from '../lib/salesScope';
import { supabaseAuth } from '../middleware/auth';

/** GET /delivery-orders-mfg/postage-ready: the SOs staff can send by courier now (lib/postage-ready-sos.ts). */
export async function postageReadyHandler(c: Context<{ Bindings: Env; Variables: Variables }>) {
  const company = requireActiveCompanyId(c);
  if (!company.ok) return c.json(company.refusal, 409);
  const sb = c.get('supabase');
  const salespeople = await resolveSalesScopeIds(sb, c.env, c.get('houzsUser')?.id, canViewAllSales(c));
  const result = await postageReadySos(sb, c, () => getSql(resolveDatabaseUrl(c.env)), company.companyId, salespeople, async (docNos) => {
    const planned = await docsInPostagePlanning(c, docNos);
    return 'err' in planned ? null : planned.ok;
  });
  if (!result.ok) return c.json({ error: 'load_failed', message: `Could not read ${result.what}. Please try again.` }, 500);
  return c.json({ salesOrders: result.salesOrders, addressUpdates: result.addressUpdates });
}

export const deliveryOrderPostageReady = new Hono<{ Bindings: Env; Variables: Variables }>();
deliveryOrderPostageReady.use('*', supabaseAuth);
deliveryOrderPostageReady.get('/postage-ready', requirePostageOn, postageReadyHandler);
