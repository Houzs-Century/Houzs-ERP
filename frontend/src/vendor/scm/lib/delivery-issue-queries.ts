import { useQuery, type QueryClient } from '@tanstack/react-query';
import { fmtDate } from '@2990s/shared';
import { authedFetch } from './authed-fetch';
import { uploadSlipFull } from './slip';
import { deliveryIssueKindLabel } from './delivery-issue-kinds';
import type { ProblemReasonView } from './delivery-problem-queries';
import type { JobRef } from './delivery-job';
import { api } from '../../../api/client';

export type DeliveryIssue = {
  id: string;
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
  labels?: string[];
};

/** `reattemptDate` (YYYY-MM-DD or '') is sent only for a stop that did not go through. */
export type DeliveryIssueDraft = { kinds: string[]; note: string; photos: File[]; reattemptDate: string };

export const DELIVERY_ISSUES_KEY = ['delivery-issues'] as const;

/** Every issue read shares one root so a report refreshes every screen. */
export function invalidateDeliveryIssues(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: DELIVERY_ISSUES_KEY });
}

/** What is wrong with the draft, in the crew's words; null when it can be sent.
    `reasons`: the company's Problem list while the delivery to invoice flow
    runs (a ticked reason that needs a note needs one); null = the fixed list. */
export function deliveryIssueDraftError(d: DeliveryIssueDraft, reasons: readonly ProblemReasonView[] | null): string | null {
  if (!d.kinds.length) return 'Tick at least one problem.';
  if (reasons) {
    const needing = reasons.find((r) => r.needsNote && d.kinds.includes(r.code));
    return needing && !d.note.trim() ? `Describe the problem when you tick "${needing.label}".` : null;
  }
  if (d.kinds.includes('other') && !d.note.trim()) return 'Describe the problem when you tick "Other".';
  return null;
}

/** The ticked reasons in words: the server's labels (the company's own list), else the fixed list. */
export function deliveryIssueSummary(i: Pick<DeliveryIssue, 'kinds' | 'labels'>): string {
  return i.labels?.length ? i.labels.join(', ') : i.kinds.map(deliveryIssueKindLabel).join(', ');
}

/** A Problem the driver pressed that Operation has not decided yet. */
export const issueAwaitsOperation = (i: Pick<DeliveryIssue, 'holds_invoice' | 'resolution'>): boolean =>
  i.holds_invoice === true && (i.resolution ?? null) === null;

/** A report made before the delivery arrived: the stop did not go through. */
export const isFailedStop = (i: Pick<DeliveryIssue, 'holds_invoice' | 'not_delivered'>): boolean =>
  i.holds_invoice === true || i.not_delivered === true;

/** The heading over a delivery's reports: a Problem the driver pressed is not a delivery with an issue. */
export const deliveryIssuesHeading = (issues: readonly Pick<DeliveryIssue, 'holds_invoice' | 'not_delivered'>[]): string =>
  (issues.some((i) => i.holds_invoice === true) ? 'Problem reported' : issues.some(isFailedStop) ? 'Not delivered' : 'Delivered with issue');

/** The Last Mile chip of a row's reports; null when it has none. */
export const issueChipText = (issues: readonly Pick<DeliveryIssue, 'holds_invoice' | 'not_delivered'>[]): string | null =>
  (issues.length === 0 ? null : issues.some(isFailedStop) ? 'Not delivered' : 'With issue');

/** Where a stop that did not go through stands; null for a report made after delivery. */
export function issueDecisionText(i: Pick<DeliveryIssue, 'holds_invoice' | 'not_delivered' | 'reattempt_date' | 'resolution'>): string | null {
  if (i.holds_invoice !== true) {
    if (i.not_delivered !== true) return null;
    return i.reattempt_date ? `Not delivered · re-attempt on ${fmtDate(i.reattempt_date)}` : 'Not delivered · no re-attempt date yet';
  }
  if (i.resolution === 'counted') return 'Operation counted it as delivered';
  if (i.resolution === 'case_closed') return 'Service case completed: counted as delivered';
  if (i.resolution === 'rescheduled') return 'Operation rescheduled it: the delivery order was cancelled';
  return 'Not delivered yet: waiting for Operation to decide';
}

/** The Service Cases page, opened on the case. */
export function serviceCaseHref(i: Pick<DeliveryIssue, 'assr_case_id'>): string | null {
  return i.assr_case_id != null ? `/assr/${i.assr_case_id}` : null;
}

/** The permissions whose holder may open a service case from a delivery report
 *  — the FE mirror of the office gate on POST /api/assr. The server also admits
 *  any company grantee / director; this narrower set is the safe direction for
 *  a button (worst case it hides from someone who could, who still has the
 *  Service Cases page). */
export const SERVICE_CASE_CREATE_PERMS = ['service_cases.create', 'service_cases.write', 'service_cases.manage'] as const;

/** The New Service Case form as a delivery report fills it
 *  (backend/src/scm/lib/delivery-issue.ts deliveryIssueCaseDraft). Reading it
 *  opens nothing: the case exists only once the form is sent. */
export type ServiceCaseDraft = {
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

/** Read once each time the form opens: what is typed over it is never replaced. */
export function useServiceCaseDraft(issueId: string) {
  return useQuery({
    queryKey: ['service-case-draft', issueId],
    queryFn: () => api.get<{ draft: ServiceCaseDraft }>(`/api/assr/delivery-issue/${encodeURIComponent(issueId)}`).then((r) => r.draft),
    staleTime: Infinity,
    gcTime: 0,
  });
}

/** The crew's photos of a report, shown on the form before any case exists. */
export const reportPhotoPaths = (d: Pick<ServiceCaseDraft, 'id' | 'photo_count'>): string[] =>
  Array.from({ length: d.photo_count }, (_, n) => `/api/assr/delivery-issue/${encodeURIComponent(d.id)}/photo/${n}`);

async function send(path: string, d: DeliveryIssueDraft, reasons: readonly ProblemReasonView[] | null): Promise<DeliveryIssue> {
  const err = deliveryIssueDraftError(d, reasons);
  if (err) throw new Error(err);
  const photoKeys: string[] = [];
  for (const f of d.photos) photoKeys.push((await uploadSlipFull({ file: f })).r2Key);
  const r = await authedFetch<{ issue: DeliveryIssue }>(path, {
    method: 'POST',
    body: JSON.stringify({ kinds: d.kinds, note: d.note.trim() || null, photoKeys, ...(d.reattemptDate ? { reattemptDate: d.reattemptDate } : {}) }),
  });
  return r.issue;
}

/** Report on a delivery order (its number or id). `reasons` as deliveryIssueDraftError. */
export const reportDoDeliveryIssue = (doRef: string, d: DeliveryIssueDraft, reasons: readonly ProblemReasonView[] | null) =>
  send(`/delivery-orders-mfg/${encodeURIComponent(doRef)}/delivery-issue`, d, reasons);

/** Report on a non-DO run-sheet job (setup / dismantle / service leg / DP job). */
export const reportJobDeliveryIssue = (job: JobRef, d: DeliveryIssueDraft) =>
  send(`/delivery-jobs/${job.sourceType}/${encodeURIComponent(job.sourceId)}/${encodeURIComponent(job.leg)}/issue`, d, null);

export function useDoDeliveryIssues(doId: string | null | undefined) {
  return useQuery({
    queryKey: [...DELIVERY_ISSUES_KEY, 'do', doId ?? ''],
    queryFn: () => authedFetch<{ issues?: DeliveryIssue[] }>(`/delivery-orders-mfg/${encodeURIComponent(doId!)}/delivery-issues`).then((r) => r.issues ?? []),
    enabled: !!doId,
    staleTime: 30_000,
  });
}

export function useSoDeliveryIssues(docNo: string | null | undefined) {
  return useQuery({
    queryKey: [...DELIVERY_ISSUES_KEY, 'so', docNo ?? ''],
    queryFn: () => authedFetch<{ issues?: DeliveryIssue[] }>(`/mfg-sales-orders/${encodeURIComponent(docNo!)}/delivery-issues`).then((r) => r.issues ?? []),
    enabled: !!docNo,
    staleTime: 30_000,
  });
}

export type RunKeys = { so?: string[]; do?: string[]; jobs?: string[] };

/** Last Mile and the crew screens: issues by SO, DO number or job key
 *  ("assr:12:delivery", the run-sheet's jobKey). */
/** `refetchMs`: an open crew stop screen asks again so a problem the other crew
 *  member reported shows without a refresh; omitted = no polling. */
export function useRunDeliveryIssues(keys: RunKeys, enabled = true, refetchMs?: number) {
  const norm = (xs?: string[]) => [...new Set(xs ?? [])].sort();
  const so = norm(keys.so), dos = norm(keys.do), jobs = norm(keys.jobs);
  const any = so.length + dos.length + jobs.length > 0;
  return useQuery({
    queryKey: [...DELIVERY_ISSUES_KEY, 'run', so.join(','), dos.join(','), jobs.join(',')],
    queryFn: () => {
      const usp = new URLSearchParams();
      if (so.length) usp.set('so', so.join(','));
      if (dos.length) usp.set('do', dos.join(','));
      if (jobs.length) usp.set('jobs', jobs.join(','));
      return authedFetch<{ issues?: DeliveryIssue[] }>(`/delivery-planning/delivery-issues?${usp.toString()}`).then((r) => r.issues ?? []);
    },
    enabled: enabled && any,
    staleTime: 30_000,
    refetchInterval: enabled && any && refetchMs ? refetchMs : false,
  });
}

type RowKeys = { rowType: string; soDocNo: string; doNumber: string | null; jobKey: string | null };

/** The issues of one Last Mile row: a sales-order row by its DO (an SO split
 *  over several DOs shows only this run's DO), else by its job. */
export function issuesForRow(issues: DeliveryIssue[] | undefined, r: RowKeys): DeliveryIssue[] {
  return (issues ?? []).filter((i) => r.rowType === 'so'
    ? !!i.delivery_order_id && (r.doNumber ? i.do_number === r.doNumber : i.so_doc_no === r.soDocNo)
    : !!r.jobKey && `${i.source_type}:${i.source_id}:${i.leg}` === r.jobKey);
}

/** The query keys for a set of Last Mile rows. */
export function runKeysOf(rows: RowKeys[]): RunKeys {
  return {
    so: rows.filter((r) => r.rowType === 'so' && r.soDocNo).map((r) => r.soDocNo),
    jobs: rows.map((r) => r.jobKey).filter((k): k is string => !!k),
  };
}
