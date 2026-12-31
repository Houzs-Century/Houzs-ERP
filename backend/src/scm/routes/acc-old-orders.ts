// ----------------------------------------------------------------------------
// acc-old-orders — PUT /acc-events/departments/old-orders { docNo, old } (owner
// 2026-12-30: 「要，开始做」): Finance marks an order as old, sold before the
// company's books start and keyed in again after, and the Performance P&L leaves
// it out (scm/lib/old-orders.ts); or takes the mark away, and it counts again. The
// order itself is not touched: each change is in its own History. Finance's money
// right, like the Department P&L's rates. Saying again what already stands changes
// nothing and writes no History.
// ----------------------------------------------------------------------------

import { loadPerformanceSettings } from '../../acc/performance-pnl';
import { requireActiveCompanyId, scopeToCompanyId } from '../lib/companyScope';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { recordSoAudit } from '../lib/so-audit';
import { historyActor } from './acc-event-commission';
import { fail } from './acc-logistics';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the acc layer */

const COUNTED = 'Counted';
const NOT_COUNTED = 'Not counted: an old order, sold before the books start';

export const saveOldOrderHandler = async (c: any): Promise<Response> => {
  if (!hasHouzsPerm(c, 'scm.payment_voucher.post')) return c.json({ error: "You don't have permission to change which orders Performance counts." }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const { companyId } = co;
  const body = (await c.req.json().catch(() => ({}))) as { docNo?: unknown; old?: unknown };
  const docNo = String(body.docNo ?? '').trim().toUpperCase();
  if (docNo === '') return c.json({ error: 'bad_doc_no', message: 'Pick an order.' }, 400);
  if (typeof body.old !== 'boolean') return c.json({ error: 'bad_old', message: 'Say whether the order is old: true or false.' }, 400);

  const sb = c.get('supabase');
  const [company, so] = await Promise.all([
    loadPerformanceSettings(sb, companyId),
    scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no').eq('doc_no', docNo), companyId).maybeSingle(),
  ]);
  if (!company.ok) return fail(c, "books' start", company.reason);
  if (so.error) return fail(c, 'order', so.error.message);
  if (company.booksStart === null) return c.json({ error: 'no_books_start', message: "This company's books have no start day, so Performance counts every order." }, 409);
  if (!so.data) return c.json({ error: 'not_found', message: `${docNo} is not an order of this company.` }, 404);

  const actor = historyActor(c);
  const saved = body.old
    ? await sb.from('acc_old_orders').insert({ company_id: companyId, so_doc_no: docNo, marked_by: actor.actorName }).select('so_doc_no').maybeSingle()
    : await scopeToCompanyId(sb.from('acc_old_orders').delete().eq('so_doc_no', docNo), companyId).select('so_doc_no').maybeSingle();
  const stood = body.old && saved.error && String(saved.error.code) === '23505';
  if (saved.error && !stood) return c.json({ error: 'save_failed', message: `${docNo} could not be changed — try again.`, reason: saved.error.message }, 500);
  if (!stood && saved.data) {
    await recordSoAudit(sb, {
      docNo, action: body.old ? 'OLD_ORDER_MARK' : 'OLD_ORDER_UNMARK', ...actor,
      fieldChanges: [{ field: 'performance', from: body.old ? COUNTED : NOT_COUNTED, to: body.old ? NOT_COUNTED : COUNTED }],
      source: 'department-pnl',
    });
  }
  return c.json({ ok: true, docNo, old: body.old });
};
