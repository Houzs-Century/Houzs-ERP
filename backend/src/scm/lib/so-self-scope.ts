import { normalizePhone } from '../shared/phone';
import { chunkIn } from './paginate-all';
import { scopeToAllowedCompanies, scopeToCompany } from './companyScope';
import { canViewAllSales, canViewAllSalesOrders, isSalesCaller } from './houzs-perms';
import { applySoScope, resolveSalesScopeIds, soDocOutOfScope } from './salesScope';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routers share one loosely-typed Hono context
export async function selfScopedSalesBlocked(c: any, docNo: string): Promise<boolean> {
  const sb = c.get('supabase');

  const { data: owned, error: ownedErr } = await scopeToCompany(
    sb.from('mfg_sales_orders').select('doc_no').eq('doc_no', docNo),
    c,
  ).maybeSingle();
  if (ownedErr || !owned) return true;

  if (canViewAllSalesOrders(c)) return false;
  const { data, error } = await sb
    .from('mfg_sales_orders')
    .select('salesperson_id, access_staff_ids, open_to_all')
    .eq('doc_no', docNo)
    .maybeSingle();
  if (error || !data) return true;
  const r = data as { salesperson_id?: number | string | null; access_staff_ids?: string[] | null; open_to_all?: boolean | null };
  return soDocOutOfScope(sb, c.env, c.get('houzsUser')?.id, false, { salespersonId: r.salesperson_id, accessStaffIds: r.access_staff_ids, openToAll: r.open_to_all });
}

/**
 * The staff uuids a SALES caller (by org field) may see on a company-wide SO
 * list or the relationship map, or null for no row scope: callers who see all
 * sales (`canViewAllSales`) and non-sales staff keep the company-wide view
 * (security audit ERP-12, 2026-12-15). Pair with `applySoScope`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routers share one loosely-typed Hono context
export async function salesRepScopeIds(c: any): Promise<string[] | null> {
  if (canViewAllSales(c) || !isSalesCaller(c)) return null;
  return resolveSalesScopeIds(c.get('supabase'), c.env, c.get('houzsUser')?.id, false);
}

/** `salesRepScopeIds` for Sales Orders: the order list's rule, so a member ticked
 *  to see every salesperson's orders is not narrowed either. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routers share one loosely-typed Hono context
export async function salesRepSoScopeIds(c: any): Promise<string[] | null> {
  if (canViewAllSalesOrders(c)) return null;
  return salesRepScopeIds(c);
}

type InSight = { ok: true; ids: string[] } | { ok: false; reason: string };

/** The asked-for order numbers that sit in the caller's companies and, for a
 *  salesperson, among the orders their order list shows. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routers share one loosely-typed Hono context
export async function soDocNosInSight(c: any, docNos: string[]): Promise<InSight> {
  const repIds = await salesRepSoScopeIds(c);
  const { data, error } = await chunkIn<{ doc_no: string }>(docNos, (batch, from, to) =>
    applySoScope(scopeToAllowedCompanies(c.get('supabase').from('mfg_sales_orders').select('doc_no').in('doc_no', batch), c), repIds)
      .order('doc_no').range(from, to));
  if (error) return { ok: false, reason: error.message };
  const seen = new Set(data.map((r) => r.doc_no));
  return { ok: true, ids: docNos.filter((d) => seen.has(d)) };
}

/** The same for delivery order ids: the active company, and a salesperson's own
 *  and downline deliveries, as the delivery order list shows them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routers share one loosely-typed Hono context
export async function doIdsInSight(c: any, doIds: string[]): Promise<InSight> {
  const repIds = await salesRepScopeIds(c);
  const { data, error } = await chunkIn<{ id: string }>(doIds, (batch, from, to) => {
    const q = scopeToCompany(c.get('supabase').from('delivery_orders').select('id').in('id', batch), c);
    return (repIds ? q.in('salesperson_id', repIds) : q).order('id').range(from, to);
  });
  if (error) return { ok: false, reason: error.message };
  const seen = new Set(data.map((r) => r.id));
  return { ok: true, ids: doIds.filter((d) => seen.has(d)) };
}

/** True when a salesperson asks for something on a delivery order that is not
 *  their own or their downline's. Office, drivers and see-all callers: never;
 *  the route's own company predicate still applies to them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routers share one loosely-typed Hono context
export async function salesRepDoBlocked(c: any, doId: string): Promise<boolean> {
  const repIds = await salesRepScopeIds(c);
  if (!repIds) return false;
  const { data, error } = await scopeToAllowedCompanies(
    c.get('supabase').from('delivery_orders').select('salesperson_id').eq('id', doId), c,
  ).maybeSingle();
  if (error || !data) return true;
  return !repIds.includes(String((data as { salesperson_id?: string | null }).salesperson_id));
}

/** True when a salesperson asks for something on a Sales Order their order
 *  list does not show. Never for the other callers: the route's own company
 *  predicate still applies to them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routers share one loosely-typed Hono context
export async function salesRepSoBlocked(c: any, docNo: string): Promise<boolean> {
  return (await salesRepSoScopeIds(c)) !== null && selfScopedSalesBlocked(c, docNo);
}

/** `salesRepSoBlocked` ahead of a `/:docNo/...` read, answering 404. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routers share one loosely-typed Hono context
export async function salesRepSoGate(c: any, next: () => Promise<void>): Promise<Response | void> {
  if (await salesRepSoBlocked(c, c.req.param('docNo'))) return c.json({ error: 'not_found' }, 404);
  return next();
}

/** The original scan of an order, or of a payment on one, opens for a
 *  salesperson only when their order list shows that order. Other callers and
 *  other kinds of document: their own route guards decide. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routers share one loosely-typed Hono context
export async function salesRepScanBlocked(c: any, kind: string, documentId: string | null): Promise<boolean> {
  if ((kind !== 'so' && kind !== 'payment') || !(await salesRepSoScopeIds(c))) return false;
  if (!documentId) return true;
  if (kind === 'so') return salesRepSoBlocked(c, documentId);
  const { data, error } = await scopeToCompany(
    c.get('supabase').from('mfg_sales_order_payments').select('so_doc_no').eq('id', documentId), c,
  ).maybeSingle();
  if (error || !data) return true;
  return salesRepSoBlocked(c, String((data as { so_doc_no: string }).so_doc_no));
}

/** The filter for a salesperson's scan jobs: scanned by them or their
 *  downline. Null for every caller whose order list is not narrowed. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routers share one loosely-typed Hono context
export async function salesRepScanJobFilter(c: any): Promise<string | null> {
  const repIds = await salesRepSoScopeIds(c);
  if (!repIds) return null;
  const me = Number(c.get('houzsUser')?.id);
  return [`salesperson_id.in.(${repIds.join(',')})`, ...(Number.isInteger(me) ? [`houzs_user_id.eq.${me}`] : [])].join(',');
}

type ConvertInto = { customerId?: string | null; phone?: string | null; debtorCode?: string | null; debtorName?: string | null };

/** Money moves off an order a salesperson's list shows, or off the same
 *  customer's (what the Convert pickers offer), never off any other. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routers share one loosely-typed Hono context
export async function convertSourceBlocked(c: any, fromDocNo: string | null | undefined, into: ConvertInto): Promise<boolean> {
  const from = String(fromDocNo ?? '').trim();
  if (!from || !(await salesRepSoScopeIds(c))) return false;
  const seen = await soDocNosInSight(c, [from]);
  if (seen.ok && seen.ids.includes(from)) return false;
  const { data, error } = await scopeToCompany(
    c.get('supabase').from('mfg_sales_orders').select('customer_id, phone, debtor_code, debtor_name').eq('doc_no', from),
    c,
  ).maybeSingle();
  if (error || !data) return true;
  const r = data as { customer_id?: string | null; phone?: string | null; debtor_code?: string | null; debtor_name?: string | null };
  const full = completePhone(into.phone);
  if (full && completePhone(r.phone) === full) return false;
  if (into.customerId) return r.customer_id !== into.customerId;
  if (into.phone) return r.phone !== into.phone;
  return !(into.debtorCode && into.debtorName && r.debtor_code === into.debtorCode && r.debtor_name === into.debtorName);
}

export const convertSourceRefusal = (fromDocNo: string | null | undefined) => ({
  error: 'convert_source_not_yours',
  message: `${String(fromDocNo ?? '').trim()} is not one of your Sales Orders or this customer's. Ask the office to move the money.`,
});

/** The stored form of a COMPLETE phone number, else null. Only the money lists
 *  cross salespeople on one; the customer search matches it inside the scope. */
export function completePhone(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim();
  if (!/^\+?[\d\s().-]+$/.test(s)) return null;
  const n = normalizePhone(s);
  return n && n.length >= 11 ? n : null;
}
