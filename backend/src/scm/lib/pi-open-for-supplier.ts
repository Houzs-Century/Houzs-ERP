// ----------------------------------------------------------------------------
// pi-open-for-supplier — one supplier's open purchase invoices, every one of
// them: what the AP Payment offers to pay (a new voucher, a voucher being
// edited, an advance's knock-off). Those pickers used to read the unpaged list,
// the newest 500 invoices of the whole company, so once the company passed 500
// an older open bill could not be picked at all (owner 2026-12-04: 为什么ap
// payment 看没有). GET /purchase-invoices?openFor=<supplier id>.
// ----------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId, scopeToCompanyId } from './companyScope';
import { paginateAll } from './paginate-all';
import { PI_LIST_SELECT } from './pi-list-read';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

const SUPPLIER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The statuses a payment can still apply to. */
export const OPEN_PI_STATUSES = ['POSTED', 'PARTIALLY_PAID'] as const;

/** The supplier's open invoices in the active company, oldest first, in the list's own row shape. */
export async function openPisForSupplier(c: Ctx, supplierId: string): Promise<Response> {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  if (!SUPPLIER_ID.test(supplierId)) {
    return c.json({ error: 'bad_supplier', message: 'openFor must be a supplier id.' }, 400);
  }
  const sb = c.get('supabase');
  const { data, error } = await paginateAll<Record<string, unknown>>((from, to) => scopeToCompanyId(
    sb.from('purchase_invoices').select(PI_LIST_SELECT).eq('supplier_id', supplierId).in('status', [...OPEN_PI_STATUSES]),
    co.companyId,
  ).order('invoice_date', { ascending: true }).order('id', { ascending: true }).range(from, to));
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  return c.json({ purchaseInvoices: data ?? [] });
}
