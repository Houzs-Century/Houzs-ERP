import { Hono } from 'hono';
import type { Env } from '../../types';
import { dbInject } from '../../middleware/db';
import { withAfterResponse } from '../../lib/after-response';
import { requestLog } from '../../middleware/requestLog';
import { captureError, describeErrorForLog } from '../../services/errorTracking';
import { ringItWhenTmsIsRefused } from '../lib/tms-refusal-bell';
import { tmsInternal } from './tms-internal';

/**
 * The only app the TmsInternalEntrypoint serves: /internal/tms and nothing else.
 * The public app does not mount these routes. An unexpected error answers the
 * contract's `{ error, message }` with no internal detail; the detail goes to
 * the Worker log and the error tracker.
 */
export const tmsInternalApp = new Hono<{ Bindings: Env }>();
tmsInternalApp.use('*', requestLog);
tmsInternalApp.use('*', async (c, next) => {
  let waitUntil: ((p: Promise<unknown>) => void) | null = null;
  try { waitUntil = c.executionCtx.waitUntil.bind(c.executionCtx); } catch { }
  return waitUntil ? withAfterResponse(waitUntil, () => next()) : next();
});
tmsInternalApp.use('*', dbInject);
tmsInternalApp.use('*', ringItWhenTmsIsRefused);
tmsInternalApp.route('/internal/tms', tmsInternal);
tmsInternalApp.notFound((c) => c.json({ error: 'not_found', message: 'No such TMS endpoint' }, 404));
tmsInternalApp.onError((err, c) => {
  console.error('[tms-internal onError]', describeErrorForLog(err), err);
  let waitUntil: ((p: Promise<unknown>) => void) | undefined;
  try {
    waitUntil = c.executionCtx.waitUntil.bind(c.executionCtx);
  } catch {
    waitUntil = undefined;
  }
  captureError(c.env, err, {
    source: 'worker',
    route: c.req.routePath || new URL(c.req.url).pathname,
    method: c.req.method,
    status: 500,
    requestId: c.get('requestId'),
    userId: null,
    companyId: null,
  }, waitUntil);
  return c.json({ error: 'internal_error', message: 'Something went wrong. Please try again.' }, 500);
});
