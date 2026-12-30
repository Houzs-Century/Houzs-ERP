import { Hono, type Context } from 'hono';
import type { Env, Variables } from '../env';
import { checkAddressUpdate, confirmAddress } from '../lib/postage-address-update';
import { parseParcelAddresses } from '../lib/postage-parcel-address';
import { requirePostageOn } from '../lib/postage-switch';
import { supabaseAuth } from '../middleware/auth';
import { postageCaller } from './delivery-order-postage-convert';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
const failed = (c: Ctx, { status, message }: { status: 404 | 409 | 500; message: string }) =>
  c.json({ error: status === 404 ? 'not_found' : status === 409 ? 'not_saved' : 'load_failed', message }, status);

/** GET /delivery-orders-mfg/postage-address?soNumber=A: the customer's reply and the address to correct. */
export async function postageAddressCheckHandler(c: Ctx) {
  const soNumber = (c.req.query('soNumber') ?? '').trim();
  if (!soNumber) return c.json({ error: 'invalid_body', message: 'Pick an SO.' }, 400);
  const who = await postageCaller(c);
  if (!who.ok) return who.answer;
  const result = await checkAddressUpdate(c, who.companyId, soNumber, who.salespeople);
  return result.ok ? c.json({ salesOrder: result.salesOrder }) : failed(c, result);
}

/** POST /delivery-orders-mfg/postage-address { soNumber, replyAt, address? }: mark the address confirmed. `address`: corrected for the parcel only. */
export async function postageAddressConfirmHandler(c: Ctx) {
  let body: { soNumber?: unknown; replyAt?: unknown; address?: unknown } | null;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json', message: 'The request could not be read. Please try again.' }, 400); }
  const soNumber = typeof body?.soNumber === 'string' ? body.soNumber.trim() : '';
  if (!soNumber) return c.json({ error: 'invalid_body', message: 'Pick an SO.' }, 400);
  const typed = body?.address == null ? new Map<string, never>() : parseParcelAddresses({ [soNumber]: body.address }, [soNumber]);
  if (!typed) return c.json({ error: 'invalid_body', message: 'A corrected address needs line 1, city, postcode and state.' }, 400);
  const who = await postageCaller(c);
  if (!who.ok) return who.answer;
  const result = await confirmAddress(c, who.companyId, soNumber, who.salespeople, typed.get(soNumber) ?? null, typeof body?.replyAt === 'string' ? body.replyAt : null);
  return result.ok ? c.json({ ok: true }) : failed(c, result);
}

export const deliveryOrderPostageAddress = new Hono<{ Bindings: Env; Variables: Variables }>();
deliveryOrderPostageAddress.use('*', supabaseAuth);
deliveryOrderPostageAddress.get('/postage-address', requirePostageOn, postageAddressCheckHandler);
deliveryOrderPostageAddress.post('/postage-address', requirePostageOn, postageAddressConfirmHandler);
