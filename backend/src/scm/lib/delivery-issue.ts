/* "Delivered with issue" — the crew reports a problem at POD (damaged, missing
   part, wrong item or colour, customer refused part, other), with photos. The
   delivery itself is NOT blocked: the DO / job is still recorded delivered; this
   adds a scm.delivery_issues row with the crew's photos kept on the POD.

   Owner 2026-11-16: the crew no longer opens the Service Case — the OFFICE does,
   from the DO / SO screen. So reportDeliveryIssue only records the report (no
   case, no service-case permission). Owner 2026-12-16: pressing the button opens
   the New Service Case form filled from the report (deliveryIssueCaseDraft) and
   writes nothing; createCaseForDeliveryIssue opens the case with what the office
   checked on that form, and files the POD photos onto it.

   The report routes (scm/routes/delivery-issues.ts) prove WHO may report on
   WHICH delivery (company scope + the crew's own job); the office create is
   gated on the service-case create gate where it is mounted (routes/assr.ts).
   This file does the work once that is proven. */
import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { scopeToAllowedCompanies, activeCompanyId, type CompanyScopeCtx } from './companyScope';
import { claimPodPhotos, doStopContext, jobStopContext } from './pod-photo-claim';
import { createAssrCase, saveAttachment, logActivity, type CreateAssrInput } from '../../services/assr';
import { notifyServiceCaseResponsible } from '../../services/assrNotify';
import { fetchScmSoContext } from '../../services/assrSoContext';
import { fmtDate } from '../shared/format';
import { JOB_SOURCE_TYPES } from '../routes/delivery-job-progress';
import {
  DELIVERY_ISSUE_KINDS, DELIVERY_ISSUE_MAX_PHOTOS, DELIVERY_ISSUE_NOTE_MAX,
} from '../shared/delivery-issue-kinds';
import { loadProblemReasons, problemReasonLabel, type ProblemReason } from './delivery-problem-reasons';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

const CATEGORY_BY_KIND: ReadonlyArray<{ kind: string | null; name: string; slug: string }> = [
  { kind: 'damaged', name: 'Handling damage(Transportation)', slug: 'installation__assembly_issue' },
  { kind: 'wrong_item', name: 'Incorrect Item Delivered(Warehouse)', slug: 'incorrect_item_delivered' },
  { kind: 'missing_part', name: 'Missing / Short Items(Warehouse)', slug: 'missing__short_items' },
  { kind: null, name: 'Others(Customer)', slug: 'others' },
];

export type IssueCategoryRow = { slug: string; name: string };

/** The category the form opens on, named by who most likely caused the problem
 *  (owner 2026-12-12) and always one the form's own list offers. `list` is the
 *  active Service Maintenance list: the standard name is looked up there, then
 *  its slug for an entry worded differently. Empty when it could not be read (the
 *  form then offers the standard names). '' = the office picks it. */
export function deliveryIssueCategory(kinds: readonly string[], list: readonly IssueCategoryRow[]): string {
  const want = CATEGORY_BY_KIND.find((c) => c.kind === null || kinds.includes(c.kind))!;
  if (!list.length) return want.name;
  const named = list.find((r) => r.name.trim().toLowerCase() === want.name.toLowerCase());
  return (named ?? list.find((r) => r.slug === want.slug))?.name ?? '';
}

export type ParsedDeliveryIssue = { kinds: string[]; note: string | null; photoKeys: unknown[]; reattemptDate: string | null };

/** What the report says happened to the stop: delivered with an issue; not
 *  delivered (the stop failed); or not delivered with the order's invoice held
 *  for Operation (the delivery to invoice flow's Problem). */
export type IssueOutcome = 'delivered' | 'not_delivered' | 'held';

/** Validates the crew's report. At least one kind; "Other" needs a note. */
export function parseDeliveryIssueBody(body: unknown):
  | { ok: true; value: ParsedDeliveryIssue }
  | { ok: false; error: string; reason: string } {
  const b = (body && typeof body === 'object' ? body : {}) as { kinds?: unknown; note?: unknown; photoKeys?: unknown };
  const allowed = new Set<string>(DELIVERY_ISSUE_KINDS.map((k) => k.value));
  const raw = Array.isArray(b.kinds) ? b.kinds : [];
  if (raw.some((k) => typeof k !== 'string' || !allowed.has(k)))
    return { ok: false, error: 'invalid_kind', reason: 'Unknown problem type. Refresh the app and try again.' };
  const kinds = DELIVERY_ISSUE_KINDS.map((k) => k.value).filter((v) => raw.includes(v));
  if (!kinds.length) return { ok: false, error: 'kind_required', reason: 'Tick at least one problem.' };
  const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, DELIVERY_ISSUE_NOTE_MAX) : null;
  if (kinds.includes('other') && !note) return { ok: false, error: 'note_required', reason: 'Describe the problem when you tick "Other".' };
  const photoKeys = Array.isArray(b.photoKeys) ? b.photoKeys : [];
  if (photoKeys.length > DELIVERY_ISSUE_MAX_PHOTOS)
    return { ok: false, error: 'too_many_photos', reason: `At most ${DELIVERY_ISSUE_MAX_PHOTOS} photos per report.` };
  return { ok: true, value: { kinds, note, photoKeys, reattemptDate: null } };
}

/** The photo list of a report: the same cap whichever list the kinds come from. */
export function parseIssuePhotoKeys(body: unknown): { ok: true; photoKeys: unknown[] } | { ok: false; error: string; reason: string } {
  const b = (body && typeof body === 'object' ? body : {}) as { photoKeys?: unknown };
  const photoKeys = Array.isArray(b.photoKeys) ? b.photoKeys : [];
  if (photoKeys.length > DELIVERY_ISSUE_MAX_PHOTOS)
    return { ok: false, error: 'too_many_photos', reason: `At most ${DELIVERY_ISSUE_MAX_PHOTOS} photos per report.` };
  return { ok: true, photoKeys };
}

/** The issue description a report puts on the form: the problem first, then who
 *  reported it and on which delivery. `reasons` names the kinds (the company's
 *  Problem list); `outcome` says whether the delivery went through. */
export function deliveryIssueComplaint(r: {
  where: string; kinds: readonly string[]; note: string | null; reporter: string | null; reportedOn: string | null;
  reasons: readonly ProblemReason[]; outcome: IssueOutcome;
}): string {
  const problem = r.kinds.map((k) => problemReasonLabel(k, r.reasons)).join(', ');
  return [
    r.note ? `${problem}: ${r.note}` : `${problem}.`,
    `Reported by the delivery crew${r.reporter ? ` (${r.reporter})` : ''}${r.reportedOn ? ` on ${r.reportedOn}` : ''}, ${r.where}.`,
    r.outcome === 'held'
      ? 'The driver pressed Problem: the delivery is not counted as delivered and the order is not invoiced until this case is completed or Operation counts it delivered.'
      : r.outcome === 'not_delivered'
        ? 'The delivery did not go through: it is recorded as not delivered.'
        : 'The delivery was recorded as delivered with this issue.',
  ].join('\n');
}

export type DeliveryIssueTarget = {
  companyId: number | null;
  deliveryOrderId: string | null;
  doNumber: string | null;
  soDocNo: string | null;
  job: { sourceType: 'dp' | 'project' | 'assr'; sourceId: string; leg: string } | null;
};

/** A delivery issue as stored; `labels` are its ticked reasons in the
 *  company's own words, added by listDeliveryIssues. */
export type DeliveryIssueRow = {
  id: string;
  company_id: number | null;
  delivery_order_id: string | null;
  do_number: string | null;
  so_doc_no: string | null;
  source_type: string | null;
  source_id: string | null;
  leg: string | null;
  kinds: string[];
  note: string | null;
  photo_keys: string[];
  assr_case_id: number | null;
  assr_no: string | null;
  reported_by: number | null;
  reported_at: string;
  holds_invoice?: boolean | null;
  not_delivered?: boolean | null;
  reattempt_date?: string | null;
  resolution?: string | null;
  resolved_at?: string | null;
  labels?: string[];
};


type Res<T> = { data: T | null; error: { message: string } | null };

/** Save the report. `outcome` 'held': the driver pressed Problem on a
 *  delivery that has not arrived, with the delivery-to-invoice flow on, so the
 *  order's invoice waits for Operation (delivery-problems.ts). */
export async function reportDeliveryIssue(c: Ctx, target: DeliveryIssueTarget, issue: ParsedDeliveryIssue, outcome: IssueOutcome):
  Promise<{ ok: true; issue: DeliveryIssueRow } | { ok: false; status: 400 | 500; error: string; reason: string }> {
  const sb = c.get('supabase');
  const me = Number(c.get('houzsUser')?.id) || null;

  const stopContext = target.job ? jobStopContext(target.job) : target.deliveryOrderId ? doStopContext(target.deliveryOrderId) : null;
  const claim = await claimPodPhotos(sb, c, { houzsUserId: me, stopContext }, issue.photoKeys);
  if (!claim.ok) return { ok: false, status: 400, error: 'photo_not_accepted', reason: claim.reason };
  const photoKeys = claim.keys;
  const companyId = target.companyId ?? activeCompanyId(c) ?? null;

  const { data: insertedRow, error: insErr } = (await sb.from('delivery_issues').insert({
    company_id: companyId,
    delivery_order_id: target.deliveryOrderId,
    do_number: target.doNumber,
    so_doc_no: target.soDocNo,
    source_type: target.job?.sourceType ?? null,
    source_id: target.job?.sourceId ?? null,
    leg: target.job?.leg ?? null,
    kinds: issue.kinds,
    note: issue.note,
    photo_keys: photoKeys,
    reported_by: me,
    ...(outcome === 'held' ? { holds_invoice: true } : {}),
    ...(outcome !== 'delivered' ? { not_delivered: true, reattempt_date: issue.reattemptDate } : {}),
  }).select('*').single()) as Res<DeliveryIssueRow>;
  if (insErr || !insertedRow) return { ok: false, status: 500, error: 'save_failed', reason: insErr ? insErr.message : 'The issue was not saved.' };
  return { ok: true, issue: insertedRow };
}

/** The office context for the case actions below: company scope + env. The
 *  caller passes the supabase client and the actor explicitly, so this works
 *  from the ASSR router (getSupabaseService, no c.get('supabase')) as well as
 *  from an scm route. */
export type DeliveryIssueCaseCtx = CompanyScopeCtx & { env: Env };

type Refused<S extends number> = { ok: false; status: S; error: string; reason: string };

async function loadReport(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
  sb: any, c: DeliveryIssueCaseCtx, issueId: string,
): Promise<{ ok: true; row: DeliveryIssueRow } | Refused<404 | 500>> {
  const { data: row, error } = (await scopeToAllowedCompanies(
    sb.from('delivery_issues').select('*').eq('id', issueId),
    c,
  ).maybeSingle()) as Res<DeliveryIssueRow>;
  if (error) return { ok: false, status: 500, error: 'load_failed', reason: error.message };
  if (!row) return { ok: false, status: 404, error: 'not_found', reason: 'This delivery report could not be found.' };
  return { ok: true, row };
}

/** What a report was made on, in the words a screen shows: its delivery order,
 *  or the crew's job when it was not a delivery order. */
export function reportedOnLabel(r: Pick<DeliveryIssueRow, 'delivery_order_id' | 'do_number' | 'leg'>): string {
  if (r.do_number) return r.do_number;
  return r.delivery_order_id ? 'a delivery order' : `${(r.leg ?? 'delivery').toLowerCase()} job`;
}

/** The New Service Case form as a report fills it. `assr_no` is set when a case
 *  was already opened for the report. */
export type DeliveryIssueCaseDraft = {
  id: string;
  reported_on: string;
  doc_no: string | null;
  customer_name: string | null;
  phone: string | null;
  ref_no: string | null;
  complaint_issue: string;
  issue_category: string;
  photo_count: number;
  assr_case_id: number | null;
  assr_no: string | null;
};

/** Reads only: nothing is opened, filed or notified until the office presses
 *  Create Case (createCaseForDeliveryIssue). */
export async function deliveryIssueCaseDraft(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
  sb: any, c: DeliveryIssueCaseCtx, issueId: string,
): Promise<{ ok: true; draft: DeliveryIssueCaseDraft } | Refused<404 | 500>> {
  const loaded = await loadReport(sb, c, issueId);
  if (!loaded.ok) return loaded;
  const { row } = loaded;

  const where = row.delivery_order_id
    ? `${reportedOnLabel(row)}${row.so_doc_no ? ` (SO ${row.so_doc_no})` : ''}`
    : `${reportedOnLabel(row)} ${row.source_id ?? ''}${row.so_doc_no ? ` (SO ${row.so_doc_no})` : ''}`.trim();

  let reporter: string | null = null;
  if (row.reported_by != null) {
    try {
      const u = await c.env.DB.prepare('SELECT name FROM users WHERE id = ?')
        .bind(row.reported_by).first<{ name: string | null }>();
      reporter = u?.name ?? null;
    } catch { }
  }

  let reasons: readonly ProblemReason[] = [];
  if (row.company_id != null) {
    const read = await loadProblemReasons(sb, row.company_id);
    if (read.ok) reasons = read.reasons;
  }

  let categories: IssueCategoryRow[] = [];
  try {
    const read = await c.env.DB.prepare('SELECT slug, name FROM assr_issue_categories WHERE active = 1').all<IssueCategoryRow>();
    categories = read.results;
  } catch { }

  const so = row.so_doc_no ? (await fetchScmSoContext(c.env, row.so_doc_no))?.context : null;
  const text = (v: unknown): string | null => (v == null ? null : String(v).trim() || null);
  return {
    ok: true,
    draft: {
      id: row.id,
      reported_on: reportedOnLabel(row),
      doc_no: row.so_doc_no,
      customer_name: text(so?.DebtorName),
      phone: text(so?.Phone1),
      ref_no: text(so?.Ref),
      complaint_issue: deliveryIssueComplaint({
        where, kinds: row.kinds, note: row.note, reporter,
        reportedOn: row.reported_at ? fmtDate(row.reported_at) : null,
        reasons,
        outcome: row.holds_invoice === true && row.resolution == null ? 'held' : row.not_delivered === true ? 'not_delivered' : 'delivered',
      }),
      issue_category: deliveryIssueCategory(row.kinds, categories),
      photo_count: row.photo_keys.length,
      assr_case_id: row.assr_case_id,
      assr_no: row.assr_no,
    },
  };
}

/** The storage key of the report's n-th photo, for the form to show before a
 *  case exists (the case's own attachment route only serves a filed photo). */
export async function deliveryIssuePhotoKey(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
  sb: any, c: DeliveryIssueCaseCtx, issueId: string, n: number,
): Promise<{ ok: true; key: string } | Refused<404 | 500>> {
  const loaded = await loadReport(sb, c, issueId);
  if (!loaded.ok) return loaded;
  const key = loaded.row.photo_keys[n];
  return key ? { ok: true, key } : { ok: false, status: 404, error: 'not_found', reason: 'This delivery report has no such photo.' };
}

/** Opens the case for a report with what the office checked on the form. The
 *  order, the delivery order and the company are the report's own. */
export async function createCaseForDeliveryIssue(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
  sb: any,
  c: DeliveryIssueCaseCtx,
  issueId: string,
  form: CreateAssrInput,
  actorUserId: number | null,
): Promise<
  | { ok: true; caseId: number; assrNo: string; issue: DeliveryIssueRow }
  | Refused<404 | 409 | 500>
> {
  const loaded = await loadReport(sb, c, issueId);
  if (!loaded.ok) return loaded;
  const { row } = loaded;
  if (row.assr_case_id != null) {
    return { ok: false, status: 409, error: 'already_linked',
      reason: `A service case${row.assr_no ? ` (${row.assr_no})` : ''} was already opened for this report.` };
  }

  let assr: { id: number; assr_no: string };
  try {
    assr = await createAssrCase(c.env, {
      ...form,
      doc_no: row.so_doc_no || form.doc_no,
      delivery_order: row.do_number,
      created_by: actorUserId ?? undefined,
      company_id: row.company_id ?? form.company_id,
    });
  } catch (e) {
    return { ok: false, status: 500, error: 'case_failed',
      reason: `The service case could not be opened: ${(e as Error).message}. The report is still here; try again.` };
  }

  try {
    for (const key of row.photo_keys) await saveAttachment(c.env, assr.id, key, null, 'image/jpeg', 'complaint', actorUserId);
    if (row.photo_keys.length) {
      await logActivity(c.env, assr.id, 'attachment_added', null, 'Delivery issue',
        `Delivery crew's ${row.photo_keys.length} POD photo${row.photo_keys.length === 1 ? '' : 's'} filed on the case`, actorUserId,
        { category: 'service', source_channel: 'app' });
    }
  } catch (e) {
    console.warn(`[delivery-issue] photos not filed on ${assr.assr_no}:`, (e as Error).message);
  }

  const { data: linked, error: linkErr } = await scopeToAllowedCompanies(
    sb.from('delivery_issues').update({ assr_case_id: assr.id, assr_no: assr.assr_no }).eq('id', issueId),
    c,
  ).select('*').single();
  if (linkErr || !linked) {
    return { ok: false, status: 500, error: 'link_failed',
      reason: `Service case ${assr.assr_no} was opened, but the delivery report was not linked to it. Note the case number; do not create it again.` };
  }

  try {
    const picRow = await c.env.DB.prepare(
      'SELECT assigned_to, assigned_to_2, sales_agent, customer_name FROM assr_cases WHERE id = ?',
    ).bind(assr.id).first<{ assigned_to: number | null; assigned_to_2: number | null; sales_agent: string | null; customer_name: string | null }>();
    if (picRow) {
      await notifyServiceCaseResponsible(c.env, {
        reason: 'created', assrNo: assr.assr_no, customerName: picRow.customer_name,
        userIds: [picRow.assigned_to, picRow.assigned_to_2], agentNames: [picRow.sales_agent],
      });
    }
  } catch (e) {
    console.warn(`[delivery-issue] notify failed for ${assr.assr_no}:`, (e as Error).message);
  }

  return { ok: true, caseId: assr.id, assrNo: assr.assr_no, issue: linked as DeliveryIssueRow };
}

export type DeliveryIssueFilter = {
  deliveryOrderIds?: string[];
  doNumbers?: string[];
  soDocNos?: string[];
  jobKeys?: string[];
};

const MAX_FILTER_VALUES = 300;

/** The issues matching ANY of the filter's keys, newest first, inside the
 *  caller's allowed companies. An empty filter returns nothing. */
export async function listDeliveryIssues(c: Ctx, f: DeliveryIssueFilter): Promise<DeliveryIssueRow[]> {
  const clean = (xs: string[] | undefined) => [...new Set((xs ?? []).map((x) => x.trim()).filter(Boolean))].slice(0, MAX_FILTER_VALUES);
  const ids = clean(f.deliveryOrderIds).filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  const dos = clean(f.doNumbers);
  const sos = clean(f.soDocNos);
  const jobs = clean(f.jobKeys).map((k) => k.split(':')).filter((p) => p.length === 3 && (JOB_SOURCE_TYPES as readonly string[]).includes(p[0]!));
  const q = (v: string) => `"${v.replace(/["\\]/g, '')}"`;
  const arms: string[] = [];
  if (ids.length) arms.push(`delivery_order_id.in.(${ids.join(',')})`);
  if (dos.length) arms.push(`do_number.in.(${dos.map(q).join(',')})`);
  if (sos.length) arms.push(`so_doc_no.in.(${sos.map(q).join(',')})`);
  for (const [t, id, leg] of jobs) arms.push(`and(source_type.eq.${t},source_id.eq.${q(id!)},leg.eq.${q(leg!)})`);
  if (!arms.length) return [];
  const { data, error } = (await scopeToAllowedCompanies(
    c.get('supabase').from('delivery_issues').select('*').or(arms.join(',')),
    c,
  ).order('reported_at', { ascending: false }).limit(500)) as { data: DeliveryIssueRow[] | null; error: { message: string } | null };
  if (error) throw new Error(error.message);
  return withReasonLabels(c.get('supabase'), data ?? []);
}

/** Each report's ticked codes in its company's words; a list that cannot be
    read falls back to the built-in words, never fails the read. */
export async function withReasonLabels(sb: Ctx['var']['supabase'], rows: DeliveryIssueRow[]): Promise<DeliveryIssueRow[]> {
  const lists = new Map<number, readonly ProblemReason[]>();
  for (const co of new Set(rows.map((r) => r.company_id).filter((x): x is number => x != null))) {
    const read = await loadProblemReasons(sb, co);
    lists.set(co, read.ok ? read.reasons : []);
  }
  return rows.map((r) => {
    const reasons = r.company_id != null ? lists.get(r.company_id) ?? [] : [];
    return { ...r, labels: (Array.isArray(r.kinds) ? r.kinds : []).map((k) => problemReasonLabel(k, reasons)) };
  });
}
