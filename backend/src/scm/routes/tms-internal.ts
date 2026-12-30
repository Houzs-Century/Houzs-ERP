import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import type { Env } from '../../types';
import { timingSafeEqualStr } from '../../services/auth';
import { getSupabaseService } from '../../db/supabase';
import { getSql, resolveDatabaseUrl } from '../../db/pg';
import { clearIdempotencyNoWrite, idempotency, markIdempotencyNoWrite } from '../../middleware/idempotency';
import { stockTxOver } from '../lib/stock-post-tx';
import { createPostageDrafts, type PostageDraftDeps, type PostageDraftRules } from '../lib/tms-postage-drafts';
import { isUuid, parsePostageDrafts, type PostageParcel } from '../lib/tms-postage-drafts-parse';
import { repeatedPostageDrafts } from '../lib/tms-postage-repeat';
import { checkDoStockAvailability, finishDoShips, loadSoHeaderForConversion, resolveShipCommitments, returnDoRacksOnCancel, reverseInventoryCore, shipDoInTx } from './delivery-orders-mfg';
import { confirmPostageDos, parseConfirmPostage } from '../lib/tms-postage-confirm';
import { markPostagePickedUp, parsePickedUp } from '../lib/tms-postage-picked-up';
import { markPostageDelivered, parseDelivered } from '../lib/tms-postage-delivered';
import { cancelPostageDo, parseCancel } from '../lib/tms-postage-cancel';
import { reconcileUncostedAfterIn } from '../lib/oversell-retrocost';
import { maybeSendDeliveryOrderEmail } from '../lib/do-email';
import { parseDoIds, readPostageDoLines } from '../lib/tms-postage-do-lines';
import { readCompanyWarehouses } from '../lib/tms-warehouses';
import { readSoPostageDos } from '../lib/tms-so-postage-dos';
import { parseTmsAlert, raiseTmsAlert } from '../lib/tms-alerts';
import { POSTAGE_OFF, postageIsOn } from '../lib/postage-switch';

/** What every /internal/tms handler knows about the call. */
export type TmsInternalVars = {
  companyId: number;
  actingUser: string;
  actor: string;
};

export type TmsInternalEnv = { Bindings: Env; Variables: TmsInternalVars };

/** The contract's error body: `{ error, message }`. */
export function tmsError(c: Context<TmsInternalEnv>, status: 400 | 401 | 404 | 409 | 500 | 503, error: string, message: string) {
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

/** The router the nine endpoint tasks (erp-ep1 to erp-ep9) add their routes to. */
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

const NO_ERP_USER = 0;

const createKey: MiddlewareHandler<TmsInternalEnv> = async (c, next) => {
  if (!isUuid(c.req.header('idempotency-key'))) return tmsError(c, 400, 'invalid_body', 'Idempotency-Key is missing or not a UUID');
  c.set('userId', NO_ERP_USER);
  await next();
};

const lorryRules: PostageDraftRules = {
  checkStock: checkDoStockAvailability,
  resolveCommitments: async (sb, lines, warehouseId, shortages, companyId) =>
    (await resolveShipCommitments(sb, lines, warehouseId, shortages, companyId)).bindings,
  loadSoHeader: loadSoHeaderForConversion,
};

type DraftsEnv = { Bindings: Env; Variables: TmsInternalVars & { parcels: PostageParcel[]; draftDeps: PostageDraftDeps } };

const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const alreadyMade: MiddlewareHandler<DraftsEnv> = async (c, next) => {
  const parsed = parsePostageDrafts(jsonOf(await c.req.raw.clone().text()));
  if (!parsed.ok) return c.json({ error: 'invalid_body', message: parsed.message }, 400);
  const url = resolveDatabaseUrl(c.env);
  if (!url) return c.json({ error: 'database_unavailable', message: 'The database is not available. Nothing was created' }, 503);
  const deps: PostageDraftDeps = {
    sb: getSupabaseService(c.env),
    runTx: stockTxOver(getSql(url)),
    companyId: c.get('companyId'),
    actor: c.get('actor'),
    idempotencyKey: c.req.header('idempotency-key')!,
    rules: lorryRules,
  };
  const made = await repeatedPostageDrafts(deps, parsed.parcels);
  if (made && !made.ok) return c.json(made.body, made.status);
  if (made) return c.json({ parcels: made.parcels }, 201, { 'Idempotent-Replay': 'true' });
  c.set('parcels', parsed.parcels);
  c.set('draftDeps', deps);
  return next();
};

const onlyWhileOn: MiddlewareHandler<DraftsEnv> = async (c, next) => {
  if (!(await postageIsOn(c.get('draftDeps').sb))) return c.json(POSTAGE_OFF, 409);
  return next();
};

tmsInternal.post('/delivery-orders/postage-drafts', createKey, alreadyMade, onlyWhileOn, idempotency as unknown as MiddlewareHandler<DraftsEnv>, async (c) => {
  markIdempotencyNoWrite(c);
  const result = await createPostageDrafts(c.get('draftDeps'), c.get('parcels'));
  if (!result.ok) return c.json(result.body, result.status);
  clearIdempotencyNoWrite(c);
  return c.json({ parcels: result.parcels }, 201);
});

tmsInternal.post('/delivery-orders/postage-confirmed', async (c) => {
  const parsed = parseConfirmPostage(jsonOf(await c.req.text()));
  if (!parsed.ok) return tmsError(c, 400, 'invalid_body', parsed.message);
  const url = resolveDatabaseUrl(c.env);
  if (!url) return tmsError(c, 503, 'database_unavailable', 'The database is not available. Nothing was confirmed');
  const deliveryOrders = await confirmPostageDos({
    sb: getSupabaseService(c.env),
    runTx: stockTxOver(getSql(url)),
    companyId: c.get('companyId'),
    actor: c.get('actor'),
    rules: { shipInTx: shipDoInTx, finishShips: finishDoShips },
  }, parsed.ids);
  if (!deliveryOrders) return tmsError(c, 503, 'not_confirmed', 'Nothing was confirmed. Please try again');
  return c.json({ deliveryOrders });
});

tmsInternal.post('/delivery-orders/:doId/picked-up', async (c) => {
  const doId = c.req.param('doId').toLowerCase();
  if (!isUuid(doId)) return tmsError(c, 400, 'invalid_body', 'The DO id is not a UUID');
  const parsed = parsePickedUp(jsonOf(await c.req.text()));
  if (!parsed.ok) return tmsError(c, 400, 'invalid_body', parsed.message);
  const url = resolveDatabaseUrl(c.env);
  if (!url) return tmsError(c, 503, 'database_unavailable', 'The database is not available. Nothing was changed');
  const done = await markPostagePickedUp({
    sb: getSupabaseService(c.env),
    runTx: stockTxOver(getSql(url)),
    companyId: c.get('companyId'),
    actor: c.get('actor'),
    rules: { shipInTx: shipDoInTx, finishShips: finishDoShips },
    emailCustomer: (sb, id) => maybeSendDeliveryOrderEmail(sb, c.env, id),
  }, doId, parsed.pickedUpAt);
  return done.ok ? c.json(done.result) : tmsError(c, done.status, done.error, done.message);
});

tmsInternal.post('/delivery-orders/:doId/delivered', async (c) => {
  const doId = c.req.param('doId').toLowerCase();
  if (!isUuid(doId)) return tmsError(c, 400, 'invalid_body', 'The DO id is not a UUID');
  const parsed = parseDelivered(jsonOf(await c.req.text()));
  if (!parsed.ok) return tmsError(c, 400, 'invalid_body', parsed.message);
  const url = resolveDatabaseUrl(c.env);
  if (!url) return tmsError(c, 503, 'database_unavailable', 'The database is not available. Nothing was changed');
  const done = await markPostageDelivered({
    sb: getSupabaseService(c.env),
    runTx: stockTxOver(getSql(url)),
    companyId: c.get('companyId'),
    actor: c.get('actor'),
    rules: { shipInTx: shipDoInTx, finishShips: finishDoShips },
    emailCustomer: (sb, id) => maybeSendDeliveryOrderEmail(sb, c.env, id),
  }, doId, parsed.deliveredAt);
  return done.ok ? c.json(done.result) : tmsError(c, done.status, done.error, done.message);
});

tmsInternal.post('/delivery-orders/:doId/cancel', async (c) => {
  const doId = c.req.param('doId').toLowerCase();
  if (!isUuid(doId)) return tmsError(c, 400, 'invalid_body', 'The DO id is not a UUID');
  const parsed = parseCancel(jsonOf(await c.req.text()));
  if (!parsed.ok) return tmsError(c, 400, 'invalid_body', parsed.message);
  const url = resolveDatabaseUrl(c.env);
  if (!url) return tmsError(c, 503, 'database_unavailable', 'The database is not available. Nothing was cancelled');
  const done = await cancelPostageDo({
    sb: getSupabaseService(c.env),
    runTx: stockTxOver(getSql(url)),
    companyId: c.get('companyId'),
    actor: c.get('actor'),
    rules: {
      reverseStock: reverseInventoryCore,
      settleReturnedCost: reconcileUncostedAfterIn,
      returnRacks: (tx, id, doNumber, by, companyId) => returnDoRacksOnCancel(tx, id, doNumber, by, companyId, 'cancel'),
    },
  }, doId, parsed.reason);
  return done.ok ? c.json(done.result) : tmsError(c, done.status, done.error, done.message);
});

tmsInternal.post('/alerts', async (c) => {
  const parsed = parseTmsAlert(jsonOf(await c.req.text()));
  if (!parsed.ok) return tmsError(c, 400, 'invalid_body', parsed.message);
  const result = await raiseTmsAlert(c.env, getSupabaseService(c.env), c.get('companyId'), parsed.alert);
  return result ? c.json(result) : tmsError(c, 404, 'not_found_in_company', 'This company has no such delivery order.');
});
