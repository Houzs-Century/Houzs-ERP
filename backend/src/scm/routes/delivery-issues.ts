import { Hono, type Context } from 'hono';
import type { Env, Variables } from '../env';
import { supabaseAuth } from '../middleware/auth';
import { scopeToAllowedCompanies } from '../lib/companyScope';
import { resolveDeliveryScope, scopeMatchesAssignment } from '../lib/deliveryScope';
import { selfScopedSalesBlocked, salesRepDoBlocked } from '../lib/so-self-scope';
import { fetchDoCrewAssignment } from './delivery-pod-context';
import { parseJob, loadJob } from './delivery-job-progress';
import {
  parseDeliveryIssueBody, parseIssuePhotoKeys, reportDeliveryIssue, listDeliveryIssues, type ParsedDeliveryIssue,
} from '../lib/delivery-issue';
import { DEFAULT_PROBLEM_REASONS, parseProblemReport, parseReattemptDate } from '../lib/delivery-problem-reasons';
import { doProblemFlow, loadProblemFlow, notifyDeliveryProblem } from '../lib/delivery-problems';
import { loadDeliveredOnBox } from '../lib/delivered-on';
import { doHasArrived } from '../shared/do-shipped-states';
import { todayMyt } from '../lib/my-time';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

const NOT_YOUR_JOB = 'You can only report a problem on a delivery assigned to you.';
const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

async function readBody(c: Ctx): Promise<unknown> {
  try { return await c.req.json(); } catch { return null; }
}

export const doDeliveryIssues = new Hono<{ Bindings: Env; Variables: Variables }>();
doDeliveryIssues.use('*', supabaseAuth);

// Owner 2026-12-08: delivery-to-invoice flow; TMS feature 5 (PR #6440).
doDeliveryIssues.post('/:id/delivery-issue', async (c) => {
  const body = await readBody(c);
  const sb = c.get('supabase');
  const ref = c.req.param('id');
  const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
  const { data: header, error } = await scopeToAllowedCompanies(
    sb.from('delivery_orders').select('id, do_number, so_doc_no, status, company_id, debtor_name').eq(byId ? 'id' : 'do_number', ref),
    c,
  ).maybeSingle();
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  if (!header) return c.json({ error: 'not_found', reason: 'This delivery order could not be found.' }, 404);
  const h = header as {
    id: string; do_number: string | null; so_doc_no: string | null; status: string | null; company_id: number | null; debtor_name: string | null;
  };
  if (String(h.status ?? '').toUpperCase() === 'CANCELLED')
    return c.json({ error: 'do_cancelled', reason: 'This delivery order was cancelled.' }, 409);
  const scope = await resolveDeliveryScope(sb, c.get('houzsUser'));
  if (scope.mode !== 'all' && !scopeMatchesAssignment(scope, await fetchDoCrewAssignment(sb, h.id)))
    return c.json({ error: 'not_your_job', reason: NOT_YOUR_JOB }, 403);

  const loaded = h.company_id != null ? await loadProblemFlow(sb, h.company_id, todayMyt()) : null;
  if (loaded && !loaded.ok) return c.json({ error: 'load_failed', reason: loaded.reason }, 500);
  const flow = loaded?.ok && loaded.flow.active ? loaded.flow : null;
  const notDelivered = !doHasArrived(h.status);
  let parsed: ParsedDeliveryIssue;
  if (flow || notDelivered) {
    const reasons = loaded?.ok ? loaded.flow.reasons : DEFAULT_PROBLEM_REASONS;
    const kinds = parseProblemReport(body, reasons);
    if (!kinds.ok) return c.json({ error: kinds.error, reason: kinds.reason }, 400);
    const photos = parseIssuePhotoKeys(body);
    if (!photos.ok) return c.json({ error: photos.error, reason: photos.reason }, 400);
    const again = notDelivered ? parseReattemptDate(body, todayMyt()) : { ok: true as const, value: null };
    if (!again.ok) return c.json({ error: again.error, reason: again.reason }, 400);
    parsed = { kinds: kinds.value.kinds, note: kinds.value.note, photoKeys: photos.photoKeys, reattemptDate: again.value };
  } else {
    const old = parseDeliveryIssueBody(body);
    if (!old.ok) return c.json({ error: old.error, reason: old.reason }, 400);
    parsed = old.value;
  }
  const holds = flow !== null && notDelivered;
  try {
    const r = await reportDeliveryIssue(c, {
      companyId: h.company_id,
      deliveryOrderId: h.id,
      doNumber: h.do_number,
      soDocNo: h.so_doc_no,
      job: null,
    }, parsed, holds ? 'held' : notDelivered ? 'not_delivered' : 'delivered');
    if (!r.ok) return c.json({ error: r.error, reason: r.reason }, r.status);
    if (flow) {
      await notifyDeliveryProblem(c.env, {
        issueId: r.issue.id,
        companyId: h.company_id, doNumber: h.do_number, soDocNo: h.so_doc_no, customer: h.debtor_name,
        kinds: parsed.kinds, reasons: flow.reasons, note: parsed.note,
        reporterId: Number(c.get('houzsUser')?.id) || null, holds,
      });
    }
    return c.json({ issue: r.issue }, 201);
  } catch (e) {
    return c.json({ error: 'save_failed', reason: (e as Error).message }, 500);
  }
});

doDeliveryIssues.get('/:id/problem-flow', async (c) => {
  const ref = c.req.param('id');
  const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
  const sb = c.get('supabase');
  const { data, error } = await scopeToAllowedCompanies(
    sb.from('delivery_orders').select('id, company_id, so_doc_no, do_date, customer_delivery_date, amended_delivery_date, customer_delivered_date').eq(byId ? 'id' : 'do_number', ref),
    c,
  ).maybeSingle();
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  if (!data) return c.json({ error: 'not_found', reason: 'This delivery order could not be found.' }, 404);
  const d = data as Parameters<typeof loadDeliveredOnBox>[1];
  const flow = await doProblemFlow(sb, d.company_id, todayMyt());
  if (!flow.ok) return c.json({ error: 'load_failed', reason: flow.reason }, 500);
  if ((await resolveDeliveryScope(sb, c.get('houzsUser'))).mode !== 'all') return c.json({ ...flow.value, deliveredOn: null });
  const on = await loadDeliveredOnBox(sb, d, todayMyt());
  if (!on.ok) return c.json({ error: 'load_failed', reason: on.reason }, 500);
  return c.json({ ...flow.value, deliveredOn: on.box });
});

doDeliveryIssues.get('/:id/delivery-issues', async (c) => {
  if (await salesRepDoBlocked(c, c.req.param('id'))) return c.json({ error: 'not_found' }, 404);
  try {
    return c.json({ issues: await listDeliveryIssues(c, { deliveryOrderIds: [c.req.param('id')] }) });
  } catch (e) {
    return c.json({ error: 'load_failed', reason: (e as Error).message }, 500);
  }
});

export const soDeliveryIssues = new Hono<{ Bindings: Env; Variables: Variables }>();
soDeliveryIssues.use('*', supabaseAuth);

soDeliveryIssues.get('/:docNo/delivery-issues', async (c) => {
  if (await selfScopedSalesBlocked(c, c.req.param('docNo'))) return c.json({ error: 'not_found' }, 404);
  try {
    return c.json({ issues: await listDeliveryIssues(c, { soDocNos: [c.req.param('docNo')] }) });
  } catch (e) {
    return c.json({ error: 'load_failed', reason: (e as Error).message }, 500);
  }
});

export const jobDeliveryIssues = new Hono<{ Bindings: Env; Variables: Variables }>();
jobDeliveryIssues.use('*', supabaseAuth);

jobDeliveryIssues.post('/:sourceType/:sourceId/:leg/issue', async (c) => {
  const job = parseJob(c);
  if ('error' in job) return c.json({ error: 'invalid_job', reason: job.error }, 400);
  const parsed = parseDeliveryIssueBody(await readBody(c));
  if (!parsed.ok) return c.json({ error: parsed.error, reason: parsed.reason }, 400);
  const loaded = await loadJob(c, job.sourceType, job.sourceId, job.leg);
  if (!loaded.ok) return c.json({ error: loaded.error, reason: loaded.reason }, loaded.status);
  const row = loaded.row;
  const soDocNo = job.sourceType === 'assr' && row.doc_no ? String(row.doc_no) : null;
  try {
    const r = await reportDeliveryIssue(c, {
      companyId: loaded.companyId,
      deliveryOrderId: null,
      doNumber: null,
      soDocNo,
      job,
    }, parsed.value, 'delivered');
    if (!r.ok) return c.json({ error: r.error, reason: r.reason }, r.status);
    return c.json({ issue: r.issue }, 201);
  } catch (e) {
    return c.json({ error: 'save_failed', reason: (e as Error).message }, 500);
  }
});

export const lastMileDeliveryIssues = new Hono<{ Bindings: Env; Variables: Variables }>();
lastMileDeliveryIssues.use('*', supabaseAuth);

lastMileDeliveryIssues.get('/delivery-issues', async (c) => {
  try {
    const issues = await listDeliveryIssues(c, {
      soDocNos: list(c.req.query('so')),
      doNumbers: list(c.req.query('do')),
      jobKeys: list(c.req.query('jobs')),
    });
    return c.json({ issues });
  } catch (e) {
    return c.json({ error: 'load_failed', reason: (e as Error).message }, 500);
  }
});
