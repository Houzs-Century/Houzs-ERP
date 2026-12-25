import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { supabaseAuth } from '../middleware/auth';
import { requireActiveCompanyId, scopeToCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import { selfScopedSalesBlocked } from '../lib/so-self-scope';
import { loanerDocLines, loanerLinksForSos, soLineCandidates } from '../lib/loaner-so-link';
import type { Env, Variables } from '../env';
import { soLinesAlreadyShipped } from '../lib/loan-warehouse';
import { DO_STOCK_OUT_STATES } from '../shared/do-shipped-states';

type App = { Bindings: Env; Variables: Variables };

const linkSchema = z.object({ soItemId: z.string().uuid().nullable() });

async function setLink(c: Context<App>, kind: 'cn' | 'co', docId: string, itemId: string) {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: unknown = null;
  try { body = await c.req.json(); } catch { body = null; }
  const parsed = linkSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_body', message: 'Send { soItemId: <SO line id> | null }.' }, 400);
  const sb = c.get('supabase');
  const table = kind === 'cn' ? 'consignment_delivery_order_items' : 'consignment_sales_order_items';
  const parentCol = kind === 'cn' ? 'consignment_delivery_order_id' : 'doc_no';
  const { data: line, error: lErr } = await scopeToCompanyId(sb.from(table).select('id, so_item_id').eq('id', itemId).eq(parentCol, docId), co.companyId).maybeSingle();
  if (lErr) return c.json({ error: 'load_failed', message: lErr.message }, 500);
  if (!line) return c.json(NOT_THIS_COMPANY, 404);
  const soItemId = parsed.data.soItemId;
  const prevSoItemId = (line as { so_item_id?: string | null }).so_item_id ?? null;
  if (kind === 'cn' && prevSoItemId !== soItemId) {
    const touched = [prevSoItemId, soItemId].filter((x): x is string => !!x);
    const shipped = await soLinesAlreadyShipped(sb, co.companyId, touched, DO_STOCK_OUT_STATES);
    if (!shipped.ok) return c.json({ error: 'load_failed', message: shipped.reason }, 500);
    if (shipped.shipped) {
      return c.json({ error: 'so_line_already_delivered', message: 'That Sales Order line has already shipped on a Delivery Order, so its loaner link can no longer change. Cancel the Delivery Order first.' }, 409);
    }
  }
  if (soItemId) {
    const { data: so, error: sErr } = await scopeToCompanyId(sb.from('mfg_sales_order_items').select('id').eq('id', soItemId), co.companyId).maybeSingle();
    if (sErr) return c.json({ error: 'load_failed', message: sErr.message }, 500);
    if (!so) return c.json({ error: 'so_line_not_found', message: 'That Sales Order line is not in this company.' }, 404);
  }
  const { error: uErr } = await scopeToCompanyId(sb.from(table).update({ so_item_id: soItemId }).eq('id', itemId), co.companyId);
  if (uErr) return c.json({ error: 'save_failed', message: uErr.message }, 500);
  const res = await loanerDocLines(sb, co.companyId, kind, docId);
  if (!res.ok) return c.json({ error: 'load_failed', message: res.message }, 500);
  return c.json({ lines: res.rows });
}

async function docLinks(c: Context<App>, kind: 'cn' | 'co', id: string) {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const res = await loanerDocLines(c.get('supabase'), co.companyId, kind, id);
  if (!res.ok) return c.json({ error: 'load_failed', message: res.message }, 500);
  return c.json({ lines: res.rows });
}

async function candidates(c: Context<App>) {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const q = (c.req.query('q') ?? '').slice(0, 60);
  const itemCode = (c.req.query('itemCode') ?? '').trim().slice(0, 80) || null;
  const res = await soLineCandidates(c.get('supabase'), co.companyId, q, itemCode);
  if (!res.ok) return c.json({ error: 'load_failed', message: res.message }, 500);
  return c.json({ candidates: res.rows });
}

/** Mounted at /consignment-notes: the SO line each CN line serves. */
export const cnLoanerLinks = new Hono<App>();
cnLoanerLinks.use('*', supabaseAuth);
cnLoanerLinks.get('/so-line-candidates', candidates);
cnLoanerLinks.get('/:id/so-links', (c) => docLinks(c, 'cn', c.req.param('id')));
cnLoanerLinks.put('/:id/items/:itemId/so-link', (c) => setLink(c, 'cn', c.req.param('id'), c.req.param('itemId')));

/** Mounted at /consignment-orders: the SO line each CO line serves. */
export const coLoanerLinks = new Hono<App>();
coLoanerLinks.use('*', supabaseAuth);
coLoanerLinks.get('/so-line-candidates', candidates);
coLoanerLinks.get('/:docNo/so-links', (c) => docLinks(c, 'co', c.req.param('docNo')));
coLoanerLinks.put('/:docNo/items/:itemId/so-link', (c) => setLink(c, 'co', c.req.param('docNo'), c.req.param('itemId')));

/** Mounted at /mfg-sales-orders: the loaner CN / CO lines serving this order. */
export const soLoaners = new Hono<App>();
soLoaners.use('*', supabaseAuth);
soLoaners.get('/:docNo/loaners', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  if (await selfScopedSalesBlocked(c, c.req.param('docNo'))) return c.json({ error: 'not_found' }, 404);
  const res = await loanerLinksForSos(c.get('supabase'), co.companyId, [c.req.param('docNo')]);
  if (!res.ok) return c.json({ error: 'load_failed', message: res.message }, 500);
  return c.json({ links: res.rows });
});
