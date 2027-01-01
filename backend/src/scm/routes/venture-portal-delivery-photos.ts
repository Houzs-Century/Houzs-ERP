import { Hono } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { getSupabaseService } from '../../db/supabase';
import { writeAudit } from '../../services/audit';
import { resolveCallerStaffId } from '../lib/salesScope';
import { VP_DELIVERY_PHOTOS_KEY, isFeedEnabled, readDeliveryPhotosOn, resetFeedFlagCache } from '../lib/venture-portal-feed-flag';
import { VP_DELIVERY_PHOTOS_URL_PROBLEM, vpDeliveryPhotosUrl } from '../lib/venture-portal-delivery-photos';
import { denyManage, denyRead } from './venture-portal-feed';

/** `/venture-portal-feed/delivery-photos`: 2990's delivery photos on the Venture Portal Feed page, behind that page's own permissions. */
export const venturePortalDeliveryPhotos = new Hono<{ Bindings: Env; Variables: Variables }>();
venturePortalDeliveryPhotos.use('*', supabaseAuth);

const PHOTOS_COMPANY = '2990';

async function photosCompanyId(sb: ReturnType<typeof getSupabaseService>): Promise<{ id: number } | { error: string }> {
  const { data, error } = await sb.schema('public').from('companies').select('id').eq('code', PHOTOS_COMPANY).maybeSingle();
  if (error) return { error: error.message };
  return data ? { id: Number((data as { id: number | string }).id) } : { error: `company ${PHOTOS_COMPANY} was not found` };
}

venturePortalDeliveryPhotos.get('/delivery-photos', async (c) => {
  const denied = denyRead(c);
  if (denied) return denied;
  const sb = getSupabaseService(c.env);

  const company = await photosCompanyId(sb);
  if ('error' in company) return c.json({ error: 'company_read_failed', message: company.error }, 500);
  const [on, feedOn, cfg, summary] = await Promise.all([
    readDeliveryPhotosOn(sb),
    isFeedEnabled(sb, company.id),
    sb.from('sync_config').select('v').eq('k', 'vp.url').maybeSingle(),
    sb.rpc('vp_delivery_summary', { p_company_id: company.id }),
  ]);
  if (cfg.error) return c.json({ error: 'config_read_failed', message: cfg.error.message }, 500);
  if (summary.error) return c.json({ error: 'summary_read_failed', message: summary.error.message }, 500);

  const feedUrl = (cfg.data as { v?: string } | null)?.v ?? '';
  const url = vpDeliveryPhotosUrl(feedUrl);
  return c.json({
    on,
    feedOn,
    url,
    urlProblem: feedUrl && !url ? VP_DELIVERY_PHOTOS_URL_PROBLEM : null,
    summary: summary.data,
    canManage: denyManage(c) === null,
  });
});

venturePortalDeliveryPhotos.put('/delivery-photos/switch', async (c) => {
  const denied = denyManage(c);
  if (denied) return denied;
  const body = await c.req.json().catch(() => ({})) as { on?: unknown };
  if (typeof body.on !== 'boolean') return c.json({ error: 'on_required' }, 400);

  const sb = getSupabaseService(c.env);
  const value = body.on ? 'on' : 'off';
  const actorStaffId = await resolveCallerStaffId(sb, c.get('houzsUser')?.id ?? null);
  const { error } = await sb.from('app_config').upsert(
    {
      key: VP_DELIVERY_PHOTOS_KEY,
      value,
      description: 'ERP -> Venture Portal: 2990 delivered sofas and the photos taken at the customer`s home. `on` sends, anything else does not. Read by scm/lib/venture-portal-feed-flag.ts.',
      updated_at: new Date().toISOString(),
      updated_by: actorStaffId,
    },
    { onConflict: 'key' },
  );
  if (error) return c.json({ error: 'write_failed', message: error.message }, 500);

  await writeAudit(c.env, {
    action: 'venture_portal.delivery_photos.set',
    entityType: 'app_config',
    entityId: VP_DELIVERY_PHOTOS_KEY,
    summary: `sending 2990 delivery photos to the Venture Portal was turned ${value}`,
    meta: { value, staffId: actorStaffId },
    actorId: c.get('houzsUser')?.id ?? null,
    actorEmail: c.get('houzsUser')?.email ?? null,
  });
  resetFeedFlagCache();
  return c.json({ ok: true, on: body.on });
});

venturePortalDeliveryPhotos.post('/delivery-photos/:id/resend', async (c) => {
  const denied = denyManage(c);
  if (denied) return denied;
  const sb = getSupabaseService(c.env);
  const company = await photosCompanyId(sb);
  if ('error' in company) return c.json({ error: 'company_read_failed', message: company.error }, 500);

  const { data, error } = await sb
    .from('venture_portal_delivery_state')
    .update({ sent_digest: null, last_digest: null, last_outcome: null, last_error: null, attempts: 0, updated_at: new Date().toISOString() })
    .eq('delivery_order_id', c.req.param('id'))
    .eq('company_id', company.id)
    .select('do_number')
    .maybeSingle();
  if (error) return c.json({ error: 'write_failed', message: error.message }, 500);
  if (!data) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true, doNo: (data as { do_number: string }).do_number });
});
