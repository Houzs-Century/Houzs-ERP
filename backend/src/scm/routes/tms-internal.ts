import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import type { Env } from '../../types';
import { timingSafeEqualStr } from '../../services/auth';
import { getSupabaseService } from '../../db/supabase';
import { parseDoIds, readPostageDoLines } from '../lib/tms-postage-do-lines';
import { readCompanyWarehouses } from '../lib/tms-warehouses';
import { readSoPostageDos } from '../lib/tms-so-postage-dos';

/** What every /internal/tms handler knows about the call. */
export type TmsInternalVars = {
  companyId: number;
  actingUser: string;
  actor: string;
};

export type TmsInternalEnv = { Bindings: Env; Variables: TmsInternalVars };

/** The contract's error body: `{ error, message }`. */
export function tmsError(c: Context<TmsInternalEnv>, status: 400 | 401 | 404 | 500, error: string, message: string) {
  return c.json({ error, message }, status);
}

const COMPANY_ID = /^[1-9][0-9]*$/;

/**
 * Gate for the ERP's internal TMS endpoints (contracts/tms-internal.openapi.json).
 * These routes are served only by TmsInternalEntrypoint, the named entrypoint the
 * TMS service binding calls; the public app does not mount them. The bearer
 * token is compared in constant time with TMS_SERVICE_TOKEN, and an unset secret
 * refuses every call. X-Company-Id and X-Acting-User are required.
 */
export const requireTmsServiceToken: MiddlewareHandler<TmsInternalEnv> = async (c, next) => {
  const secret = c.env.TMS_SERVICE_TOKEN;
  const header = c.req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!secret || !token || !timingSafeEqualStr(token, secret)) {
    return tmsError(c, 401, 'bad_service_token', 'Service token missing or wrong');
  }
  const company = c.req.header('x-company-id') ?? '';
  if (!COMPANY_ID.test(company)) return tmsError(c, 400, 'invalid_body', 'X-Company-Id is missing or not a company id');
  const acting = (c.req.header('x-acting-user') ?? '').trim();
  if (!acting) return tmsError(c, 400, 'invalid_body', 'X-Acting-User is missing');
  c.set('companyId', Number(company));
  c.set('actingUser', acting);
  c.set('actor', `TMS (${acting})`);
  await next();
};

/** The router the eight endpoint tasks (erp-ep1 to erp-ep8) add their routes to. */
export const tmsInternal = new Hono<TmsInternalEnv>();
tmsInternal.use('*', requireTmsServiceToken);

tmsInternal.get('/delivery-orders/lines', async (c) => {
  const parsed = parseDoIds(c.req.query('ids'));
  if (!parsed.ok) return tmsError(c, 400, 'invalid_body', parsed.message);
  const result = await readPostageDoLines(getSupabaseService(c.env), c.get('companyId'), parsed.ids);
  if (!result.ok) return tmsError(c, 500, 'load_failed', result.message);
  return c.json({ deliveryOrders: result.deliveryOrders });
});

tmsInternal.get('/warehouses', async (c) => {
  const result = await readCompanyWarehouses(getSupabaseService(c.env), c.get('companyId'));
  if (!result.ok) return tmsError(c, 500, 'load_failed', result.message);
  return c.json({ warehouses: result.warehouses });
});

tmsInternal.get('/sales-orders/:soNumber/postage-delivery-orders', async (c) => {
  const result = await readSoPostageDos(getSupabaseService(c.env), c.get('companyId'), c.req.param('soNumber'));
  if (!result.ok) {
    return result.reason === 'not_found'
      ? tmsError(c, 404, 'not_found_in_company', result.message)
      : tmsError(c, 500, 'load_failed', result.message);
  }
  return c.json(result.so);
});
