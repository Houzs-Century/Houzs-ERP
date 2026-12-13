// ----------------------------------------------------------------------------
// mrp-supplier-picks — the supplier a purchaser chose for one SO line in the MRP
// page's per-line dropdown (owner report 2026-12-06: the pick was lost on
// reload because it lived only in the browser).
//
//   GET    /             { picks: { [soItemId]: supplierId } } for the active company
//   PUT    /:soItemId    body { supplierId } -> save the pick
//   DELETE /:soItemId    forget the pick (the line goes back to its default)
//
// Mounted in scm/index.ts behind the Purchase Order area guard: writing a pick
// needs the same access as raising the PO from MRP; reading also opens to MRP
// viewers. The page merges these over the MRP response, so a pick shows at once
// and never waits for the MRP snapshot. A pick is kept after a PO is raised
// (see the migration 20261206T1200 header).
// ----------------------------------------------------------------------------

import { Hono } from 'hono';
import { z } from 'zod';
import { supabaseAuth } from '../middleware/auth';
import { requireActiveCompanyId, scopeToCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import { paginateAll } from '../lib/paginate-all';
import type { Env, Variables } from '../env';

export const mrpSupplierPicks = new Hono<{ Bindings: Env; Variables: Variables }>();
mrpSupplierPicks.use('*', supabaseAuth);

const TABLE = 'mrp_line_supplier_picks';
const uuid = z.string().uuid();
const putSchema = z.object({ supplierId: uuid });

type PickRow = { so_item_id: string; supplier_id: string };

mrpSupplierPicks.get('/', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase');
  const { data, error } = await paginateAll<PickRow>((from, to) =>
    scopeToCompanyId(sb.from(TABLE).select('so_item_id, supplier_id'), co.companyId)
      .order('so_item_id')
      .range(from, to));
  if (error) return c.json({ error: 'fetch_failed', reason: error.message }, 500);
  const picks: Record<string, string> = {};
  for (const r of data ?? []) picks[r.so_item_id] = r.supplier_id;
  return c.json({ picks });
});

mrpSupplierPicks.put('/:soItemId', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const soItemId = c.req.param('soItemId');
  if (!uuid.safeParse(soItemId).success) return c.json({ error: 'invalid_so_item_id' }, 400);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const parsed = putSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400);
  const { supplierId } = parsed.data;

  const sb = c.get('supabase');
  const [line, supplier] = await Promise.all([
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id').eq('id', soItemId), co.companyId).maybeSingle(),
    scopeToCompanyId(sb.from('suppliers').select('id').eq('id', supplierId), co.companyId).maybeSingle(),
  ]);
  if (line.error || supplier.error) {
    return c.json({ error: 'fetch_failed', reason: (line.error ?? supplier.error)!.message }, 500);
  }
  if (!line.data || !supplier.data) return c.json(NOT_THIS_COMPANY, 404);

  const user = c.get('user') as { id?: string } | undefined;
  const setBy = user?.id && uuid.safeParse(user.id).success ? user.id : null;
  const { error } = await sb.from(TABLE).upsert(
    { so_item_id: soItemId, company_id: co.companyId, supplier_id: supplierId, set_by: setBy, set_at: new Date().toISOString() },
    { onConflict: 'so_item_id' },
  );
  if (error) return c.json({ error: 'save_failed', reason: error.message }, 500);
  return c.json({ ok: true, soItemId, supplierId });
});

mrpSupplierPicks.delete('/:soItemId', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const soItemId = c.req.param('soItemId');
  if (!uuid.safeParse(soItemId).success) return c.json({ error: 'invalid_so_item_id' }, 400);
  const sb = c.get('supabase');
  const { error } = await scopeToCompanyId(sb.from(TABLE).delete().eq('so_item_id', soItemId), co.companyId);
  if (error) return c.json({ error: 'delete_failed', reason: error.message }, 500);
  return c.json({ ok: true, soItemId });
});
