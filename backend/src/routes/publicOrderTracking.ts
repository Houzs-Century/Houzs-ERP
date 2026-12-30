import { Hono } from 'hono';
import type { Env } from '../types';
import { getSupabaseService } from '../db/supabase';
import { checkRateLimit, visitorIp } from '../middleware/rateLimit';
import { readCustomerTracking } from '../scm/lib/customer-tracking';
import { todayMyt } from '../scm/lib/my-time';
import { TRACKING_CODE_RE, trackingLinkOwner } from '../scm/lib/tms-tracking-links';

/**
 * A customer's tracking page of one SO, reachable without a login (owner 2026-12-28, Houzs-TMS D21).
 * GET /api/public/track-order/:code. The code is the credential: the TMS says which company and SO it is for, never the
 * request. A wrong, revoked or finished link all get the same answer. No name, phone, address, price or DO number.
 */
export const publicOrderTracking = new Hono<{ Bindings: Env }>();

const READ_MAX = 240;
const WINDOW_SEC = 900;

const NOT_VALID = { error: 'unknown_link', message: 'This tracking link is not valid.' };
const TRY_AGAIN = { error: 'not_available', message: 'Tracking is not available right now. Please try again in a few minutes.' };

publicOrderTracking.get('/:code', async (c) => {
  c.header('Cache-Control', 'no-store');
  const limited = await checkRateLimit(c, 'order_tracking', visitorIp(c), READ_MAX, WINDOW_SEC);
  if (limited) return limited;
  const code = c.req.param('code');
  if (!TRACKING_CODE_RE.test(code)) return c.json(NOT_VALID, 404);
  const link = await trackingLinkOwner(c.env, code);
  if (link.kind === 'unknown') return c.json(NOT_VALID, 404);
  if (link.kind === 'no_answer') return c.json(TRY_AGAIN, 503);
  try {
    const page = await readCustomerTracking(getSupabaseService(c.env), c.env, link.owner.companyId, link.owner.soNumber, todayMyt());
    return page ? c.json(page) : c.json(NOT_VALID, 404);
  } catch (e) {
    console.error('[order-tracking] could not read the SO:', e instanceof Error ? e.message : e);
    return c.json(TRY_AGAIN, 503);
  }
});
