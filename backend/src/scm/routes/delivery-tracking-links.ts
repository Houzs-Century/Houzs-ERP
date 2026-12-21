import { Hono } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId, scopeToCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import { generateToken } from '../../services/auth';

/**
 * The customer's live-tracking link for one delivery order (owner 2026-12-11).
 * Get-or-create, like the DO scan token: repeated "Copy tracking link" clicks
 * return the same live link, so a customer's open count is never reset by a
 * second copy. A cancelled order gets no link.
 */
export const deliveryTrackingLinks = new Hono<{ Bindings: Env; Variables: Variables }>();
deliveryTrackingLinks.use('*', supabaseAuth);

type Sb = Variables['supabase'];

async function liveToken(sb: Sb, doId: string, companyId: number): Promise<{ token: string | null; error: string | null }> {
  const { data, error } = await scopeToCompanyId(
    sb.from('delivery_tracking_links').select('token').eq('do_id', doId).is('revoked_at', null),
    companyId,
  ).maybeSingle();
  if (error) return { token: null, error: error.message };
  return { token: data ? String((data as { token: string }).token) : null, error: null };
}

deliveryTrackingLinks.get('/:id/tracking-link', async (c) => {
  const sb = c.get('supabase');
  const id = c.req.param('id');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const unavailable = () => c.json({ error: 'tracking_link_unavailable', message: "We couldn't make the tracking link just now. Please try again in a moment." }, 503);

  const { data: doRow, error: doErr } = await scopeToCompanyId(
    sb.from('delivery_orders').select('id, status').eq('id', id),
    co.companyId,
  ).maybeSingle();
  if (doErr) return unavailable();
  if (!doRow) return c.json(NOT_THIS_COMPANY, 404);
  if (String((doRow as { status: string }).status).toUpperCase() === 'CANCELLED') {
    return c.json({ error: 'cancelled', message: 'This delivery order is cancelled, so it has no tracking link.' }, 409);
  }

  const found = await liveToken(sb, id, co.companyId);
  if (found.error) return unavailable();
  if (found.token) return c.json({ token: found.token, path: `/portal/delivery/${found.token}` });

  const token = generateToken(24);
  const { error: insErr } = await sb.from('delivery_tracking_links').insert({
    token,
    company_id: co.companyId,
    do_id: id,
    created_by: c.get('houzsUser')?.id ?? null,
  });
  if (insErr) {
    const raced = await liveToken(sb, id, co.companyId);
    if (raced.token) return c.json({ token: raced.token, path: `/portal/delivery/${raced.token}` });
    return unavailable();
  }
  return c.json({ token, path: `/portal/delivery/${token}` });
});
