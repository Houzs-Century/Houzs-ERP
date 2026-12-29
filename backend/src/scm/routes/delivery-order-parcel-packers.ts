import { Hono, type Context } from 'hono';
import { loadRoster } from '../../lib/announcementAudience';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId } from '../lib/companyScope';
import { supabaseAuth } from '../middleware/auth';

const IDS_MAX = 100;

/** GET /delivery-orders-mfg/parcel-packers?ids=4,7: names of the staff who packed parcels. The TMS keeps only their user ids. */
export async function parcelPackersHandler(c: Context<{ Bindings: Env; Variables: Variables }>) {
  const company = requireActiveCompanyId(c);
  if (!company.ok) return c.json(company.refusal, 409);
  const ids = new Set((c.req.query('ids') ?? '').split(',').filter((id) => /^\d+$/.test(id)).map(Number));
  if (ids.size > IDS_MAX) return c.json({ error: 'invalid_query', message: `At most ${IDS_MAX} staff at a time.` }, 400);
  if (ids.size === 0) return c.json({ names: [] });
  const roster = await loadRoster(c.env as unknown as Parameters<typeof loadRoster>[0], [company.companyId]);
  return c.json({ names: roster.filter((u) => ids.has(u.id)).map(({ id, name }) => ({ id, name })) });
}

export const deliveryOrderParcelPackers = new Hono<{ Bindings: Env; Variables: Variables }>();
deliveryOrderParcelPackers.use('*', supabaseAuth);
deliveryOrderParcelPackers.get('/parcel-packers', parcelPackersHandler);
