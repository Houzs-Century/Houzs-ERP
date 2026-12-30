import { Hono, type Context } from 'hono';
import type { Env, Variables } from '../env';
import { houzsCompanyId } from '../lib/companyScope';
import { canViewAllSales } from '../lib/houzs-perms';
import { checkConversion, convertToPostage, moveBackToPlanning } from '../lib/postage-convert';
import { parseParcelAddresses } from '../lib/postage-parcel-address';
import { requirePostageOn } from '../lib/postage-switch';
import { resolveSalesScopeIds } from '../lib/salesScope';
import { supabaseAuth } from '../middleware/auth';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Work<T> = (c: Ctx, companyId: number, docNos: string[], salespeople: string[] | null) => Promise<T | { ok: false; what: string }>;

/** The most SOs one request may name. */
export const MOST_SOS = 100;

function numbersOf(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.some((n) => typeof n !== 'string' || n.trim() === '')) return null;
  const numbers = [...new Set((raw as string[]).map((n) => n.trim()))];
  return numbers.length > 0 && numbers.length <= MOST_SOS ? numbers : null;
}

/** The postage company, or the answer to a caller who is not in it. */
export function postageCompany(c: Ctx) {
  const companyId = houzsCompanyId(c);
  const allowed = c.get('allowedCompanyIds');
  if (companyId === undefined || (allowed !== undefined && !allowed.includes(companyId))) {
    return { ok: false as const, answer: c.json({ error: 'wrong_company', message: 'Only Houzs Century SOs go by postage.' }, 409) };
  }
  return { ok: true as const, companyId };
}

/** The postage company and the caller's sales scope, or the answer to a caller who is not in that company. */
export async function postageCaller(c: Ctx) {
  const company = postageCompany(c);
  if (!company.ok) return company;
  const salespeople = await resolveSalesScopeIds(c.get('supabase'), c.env, c.get('houzsUser')?.id, canViewAllSales(c));
  return { ...company, salespeople };
}

async function run<T extends { ok: true }>(c: Ctx, raw: unknown, work: Work<T>) {
  const docNos = numbersOf(raw);
  if (!docNos) return c.json({ error: 'invalid_body', message: `Pick 1 to ${MOST_SOS} SOs.` }, 400);
  const who = await postageCaller(c);
  if (!who.ok) return who.answer;
  const result = await work(c, who.companyId, docNos, who.salespeople);
  if (!result.ok) return c.json({ error: 'load_failed', message: `Could not read ${(result as { what: string }).what}. Please try again.` }, 500);
  const { ok: _ok, ...answer } = result;
  return c.json(answer);
}

async function runBody<T extends { ok: true }>(c: Ctx, workOf: (addresses: unknown, docNos: string[]) => Work<T> | null) {
  let body: { soNumbers?: unknown; addresses?: unknown } | null;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json', message: 'The request could not be read. Please try again.' }, 400); }
  const chosen = workOf(body?.addresses, numbersOf(body?.soNumbers) ?? []);
  return chosen ? run(c, body?.soNumbers, chosen) : c.json({ error: 'invalid_body', message: 'A corrected address needs line 1, city, postcode and state.' }, 400);
}

/** GET /delivery-orders-mfg/postage-convert?soNumbers=A,B: can they be converted, and to which address. */
export const postageConvertCheckHandler = async (c: Ctx) => run(c, (c.req.query('soNumbers') ?? '').split(',').filter((n) => n.trim() !== ''), checkConversion);
/** POST /delivery-orders-mfg/postage-convert { soNumbers, addresses? }: SOs that cannot be converted come back in `refused`, the others are done.
 *  `addresses`: by SO number, a corrected address for the parcel only. */
export const postageConvertHandler = (c: Ctx) => runBody(c, (addresses, named) => {
  const typed = parseParcelAddresses(addresses, named);
  return typed && ((ctx, companyId, docNos, salespeople) => convertToPostage(ctx, companyId, docNos, salespeople, typed));
});
/** POST /delivery-orders-mfg/postage-convert/undo { soNumbers }. */
export const postageConvertUndoHandler = (c: Ctx) => runBody(c, () => moveBackToPlanning);

export const deliveryOrderPostageConvert = new Hono<{ Bindings: Env; Variables: Variables }>();
deliveryOrderPostageConvert.use('*', supabaseAuth);
deliveryOrderPostageConvert.get('/postage-convert', requirePostageOn, postageConvertCheckHandler);
deliveryOrderPostageConvert.post('/postage-convert', requirePostageOn, postageConvertHandler);
deliveryOrderPostageConvert.post('/postage-convert/undo', requirePostageOn, postageConvertUndoHandler);
