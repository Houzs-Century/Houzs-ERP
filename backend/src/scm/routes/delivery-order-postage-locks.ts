import { Hono, type Context } from 'hono';
import type { Env, Variables } from '../env';
import { resolveDeliveryScope } from '../lib/deliveryScope';
import { LOCK_DAYS_MAX, postageLocks } from '../lib/postage-locks';
import { releasePostageStock, type ToRelease } from '../lib/postage-release';
import { requirePostageOn } from '../lib/postage-switch';
import { salesRepSoScopeIds } from '../lib/so-self-scope';
import { supabaseAuth } from '../middleware/auth';
import { MOST_SOS, postageCompany } from './delivery-order-postage-convert';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

/** GET /delivery-orders-mfg/postage-locks: the SOs whose stock is locked for postage, longest first (lib/postage-locks.ts).
 *  A driver sees none, a salesperson the SOs of their order list, and the office all of them, as in Postage Planning. */
export async function postageLocksHandler(c: Ctx) {
  const company = postageCompany(c);
  if (!company.ok) return company.answer;
  if ((await resolveDeliveryScope(c.get('supabase'), c.get('houzsUser'))).mode !== 'all') return c.json({ locks: [], maxDays: LOCK_DAYS_MAX });
  const result = await postageLocks(c, company.companyId, await salesRepSoScopeIds(c), null);
  if (!result.ok) return c.json({ error: 'load_failed', message: `Could not read ${result.what}. Please try again.` }, 500);
  return c.json({ locks: result.locks.map((l) => l.lock), maxDays: LOCK_DAYS_MAX });
}

function wantedOf(raw: unknown): ToRelease[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MOST_SOS) return null;
  const wanted = raw.map((r: { soNumber?: unknown; version?: unknown } | null) => ({ soNumber: typeof r?.soNumber === 'string' ? r.soNumber.trim() : '', version: r?.version }));
  if (wanted.some((w) => w.soNumber === '' || !Number.isInteger(w.version))) return null;
  return new Set(wanted.map((w) => w.soNumber)).size === wanted.length ? wanted as ToRelease[] : null;
}

/** POST /delivery-orders-mfg/postage-locks/release { salesOrders: [{ soNumber, version }] }: SOs that cannot be released come back in `refused`, the others are done. */
export async function postageReleaseHandler(c: Ctx) {
  let body: { salesOrders?: unknown } | null;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json', message: 'The request could not be read. Please try again.' }, 400); }
  const wanted = wantedOf(body?.salesOrders);
  if (!wanted) return c.json({ error: 'invalid_body', message: `Pick 1 to ${MOST_SOS} SOs.` }, 400);
  const company = postageCompany(c);
  return company.ok ? releasePostageStock(c, company.companyId, wanted, await salesRepSoScopeIds(c)) : company.answer;
}

export const deliveryOrderPostageLocks = new Hono<{ Bindings: Env; Variables: Variables }>();
deliveryOrderPostageLocks.use('*', supabaseAuth);
deliveryOrderPostageLocks.get('/postage-locks', requirePostageOn, postageLocksHandler);
deliveryOrderPostageLocks.post('/postage-locks/release', requirePostageOn, postageReleaseHandler);
