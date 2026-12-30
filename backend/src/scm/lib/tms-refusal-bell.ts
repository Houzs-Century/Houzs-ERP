import type { MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import { getSupabaseService } from '../../db/supabase';
import { afterResponse } from '../../lib/after-response';
import type { Env } from '../../types';
import { todayMyt } from './my-time';
import { raiseTmsAlert, type TmsAlert } from './tms-alerts';

const NO_COMPANY = 0;

const ONCE_A_DAY = 'You will hear about this at most once a day.';

const wrongKey = (day: string): TmsAlert => ({
  kind: 'CREATE_FAILED',
  doId: null,
  title: 'The ERP refuses the TMS: its service key is missing or wrong',
  body: `The ERP answered 401 to a call of the TMS. Until this is fixed, the TMS cannot read or update delivery orders in the ERP. Check that TMS_SERVICE_TOKEN is set in both systems and is the same. ${ONCE_A_DAY}`,
  dedupeKey: `ERP_REFUSED:401:${day}`,
});

const badRequest = (day: string, endpoint: string | null): TmsAlert => ({
  kind: 'CREATE_FAILED',
  doId: null,
  title: 'The ERP refused a request of the TMS as invalid',
  body: `The ERP answered 400 to ${endpoint ?? 'a call to an endpoint it does not have'}. Something in the request was missing or not in the form the ERP expects. This is a software fault that staff cannot correct: compare what the TMS sends with the contract of this endpoint. ${ONCE_A_DAY}`,
  dedupeKey: `ERP_REFUSED:400:${endpoint ?? 'unknown'}:${day}`,
});

/**
 * Rings IT, after the response, when the ERP answers a TMS call with 401 or 400
 * (Houzs-TMS D15): once a Malaysia day for a 401, once a day per endpoint for a
 * 400, over all companies. The words come from the status and the route pattern
 * only, because the answer's own message can repeat what the TMS sent. The
 * once-only key is kept under company 0, which no TMS call can name, so no
 * `dedupeKey` of the TMS can use it up.
 */
export const ringItWhenTmsIsRefused: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  await next();
  const { status } = c.res;
  if (status !== 401 && status !== 400) return;
  const route = matchedRoutes(c).filter((r) => r.method !== 'ALL').at(-1);
  const day = todayMyt();
  const alert = status === 401 ? wrongKey(day) : badRequest(day, route ? `${route.method} ${route.path}` : null);
  await afterResponse('TMS refusal bell', async () => raiseTmsAlert(c.env, getSupabaseService(c.env), NO_COMPANY, alert));
};
