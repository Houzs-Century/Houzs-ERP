// ----------------------------------------------------------------------------
// delivery-problems — Operation's side of the driver's Problem button (owner
// 2026-12-08: 「丢给 operation 的人决定」).
//
// A Problem is a scm.delivery_issues row with holds_invoice = true: the driver
// was at the customer, the delivery did not count, and the order's invoice
// waits. Operation settles it one of three ways:
//   - Count as delivered: the delivery counts (dated the day the driver was
//     there) and the order's invoice follows the usual rule;
//   - Open service case: the report stays open until the case is completed,
//     which counts it delivered (the invoice dated the completion day);
//   - Reschedule: the delivery order is cancelled (its stock returns) and a new
//     one is made; nothing is invoiced from the old one.
// A report made after a delivery (the driver or office reporting a complaint
// later) holds nothing; Operation opens a case for it or marks it handled.
//
// Who: the position capability scm.do.problems (Roles & Permissions), seeded
// to the Operation desks. They get the notice and may settle.
// ----------------------------------------------------------------------------

import type { Env } from '../env';
import { postPersonalNotice } from '../../services/personalNotice';
import { demoCompanyCheck } from '../../services/demoCompany';
import { rosterCompaniesSql } from '../../lib/announcementAudience';
import { ASSR_TERMINAL_STAGES, assrOpenStageSql } from '../../services/assrStages';
import { loadProblemReasons, problemReasonLabel, type ProblemReason } from './delivery-problem-reasons';
import { loadDeliveryInvoiceFlow } from './delivery-invoice-settings';
import { flowActiveOn, type DeliveryInvoiceFlowSettings } from './delivery-invoice-flow';
import { mytDateOf } from './my-time';
import { fmtDate } from '../shared/format';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout scm/lib */
type Db = any;

export const PROBLEMS_CAPABILITY = 'scm.do.problems';
export const PROBLEM_NOTICE_SOURCE = 'delivery_problem';

export type ProblemIssueRow = {
  id: string;
  company_id: number | null;
  delivery_order_id: string | null;
  do_number: string | null;
  so_doc_no: string | null;
  kinds: string[];
  note: string | null;
  photo_keys: string[];
  assr_case_id: number | null;
  assr_no: string | null;
  reported_by: number | null;
  reported_at: string;
  holds_invoice: boolean;
  not_delivered?: boolean | null;
  reattempt_date?: string | null;
  resolution: string | null;
  resolved_at: string | null;
  resolved_by: number | null;
  resolution_note: string | null;
};

export type ProblemState = 'decide' | 'waiting_case' | 'handled';

/** Where a report stands for Operation. A held Problem needs a decision until
 *  it is settled, case or not (the case only settles it once completed; a
 *  closed case with the Problem still open settles nothing more). A report
 *  made after delivery is handled once a case is opened for it. */
export function problemState(
  r: Pick<ProblemIssueRow, 'holds_invoice' | 'resolution' | 'assr_case_id'>, caseStage: string | null,
): ProblemState {
  if (r.resolution != null) return 'handled';
  if (!r.holds_invoice) return r.assr_case_id != null ? 'handled' : 'decide';
  const caseOpen = r.assr_case_id != null && !(ASSR_TERMINAL_STAGES as readonly string[]).includes(caseStage ?? '');
  return caseOpen ? 'waiting_case' : 'decide';
}

/** The PostgREST filter for the open list (decide + waiting_case). */
export const OPEN_PROBLEMS_FILTER = 'holds_invoice.eq.true,assr_case_id.is.null';

/** The day the driver was at the customer: the day a counted Problem is
 *  delivered on. */
export const reportDayOf = (r: Pick<ProblemIssueRow, 'reported_at'>): string => mytDateOf(r.reported_at);

export type ProblemFlow = { settings: DeliveryInvoiceFlowSettings; active: boolean; reasons: ProblemReason[]; customReasons: boolean };

/** The company's switch and Problem list as the phone and the report route
 *  read them: `active` = the flow runs today. */
export async function loadProblemFlow(sb: Db, companyId: number, today: string):
  Promise<{ ok: true; flow: ProblemFlow } | { ok: false; reason: string }> {
  const st = await loadDeliveryInvoiceFlow(sb, companyId);
  if (!st.ok) return st;
  const rs = await loadProblemReasons(sb, companyId);
  if (!rs.ok) return rs;
  return { ok: true, flow: { settings: st.settings, active: flowActiveOn(st.settings, today), reasons: rs.reasons, customReasons: rs.custom } };
}

/** One delivery's company's switch and live Problem list: what the driver's
 *  phone and the office photo upload show, decided the way the report route
 *  decides it. A delivery with no company has the flow off. */
export async function doProblemFlow(sb: Db, companyId: number | null, today: string):
  Promise<{ ok: true; value: { activeToday: boolean; reasons: ProblemReason[] } } | { ok: false; reason: string }> {
  if (companyId == null) return { ok: true, value: { activeToday: false, reasons: [] } };
  const loaded = await loadProblemFlow(sb, companyId, today);
  if (!loaded.ok) return loaded;
  return { ok: true, value: { activeToday: loaded.flow.active, reasons: loaded.flow.reasons } };
}

export const problemRecipients = (env: Env, companyId: number | null): Promise<number[]> => capabilityHolders(env, PROBLEMS_CAPABILITY, companyId);

/** Active users whose position holds the capability and who may work in the
 *  company (a user with no company grants belongs to every company). */
export async function capabilityHolders(env: Env, capability: string, companyId: number | null): Promise<number[]> {
  const companySql = companyId != null ? rosterCompaniesSql([companyId], 'u') : '';
  const res = await env.DB.prepare(
    `SELECT u.id AS id FROM users u
       JOIN position_capabilities pc ON pc.position_id = u.position_id AND pc.capability = ?
      WHERE COALESCE(u.status, 'active') = 'active'${companySql}`,
  ).bind(capability).all<{ id: number | string }>();
  return [...new Set((res.results ?? []).map((r) => Number(r.id)).filter((n) => Number.isFinite(n) && n > 0))];
}

/** The notice's words. App text is English only. */
export function problemNotice(p: {
  doNumber: string | null; soDocNo: string | null; customer: string | null;
  labels: readonly string[]; note: string | null; reporter: string | null; holds: boolean;
}): { title: string; body: string } {
  const who = p.reporter ?? 'The driver';
  const where = [p.customer ? `at ${p.customer}` : null, p.soDocNo ? `(SO ${p.soDocNo})` : null].filter(Boolean).join(' ');
  const lines = [
    `${who} ${p.holds ? 'pressed Problem' : 'reported a problem'}${where ? ` ${where}` : ''}: ${p.labels.join(', ')}.`,
  ];
  if (p.note) lines.push(`Note: ${p.note}`);
  lines.push(p.holds
    ? 'The order is not invoiced until you decide. Open Delivery Problems: count as delivered, open a service case, or reschedule.'
    : 'The delivery stays delivered. Open Delivery Problems to open a service case or mark it handled.');
  return { title: `Delivery problem: ${p.doNumber ?? 'a delivery'}`, body: lines.join('\n') };
}

/** Tell the Operation desks. Never throws: a report is saved whether or not
 *  the notice goes out. */
export async function notifyDeliveryProblem(
  env: Env,
  p: {
    issueId: string; companyId: number | null; doNumber: string | null; soDocNo: string | null; customer: string | null;
    kinds: readonly string[]; reasons: readonly ProblemReason[]; note: string | null;
    reporterId: number | null; holds: boolean;
  },
): Promise<void> {
  try {
    if ((await demoCompanyCheck(env, p.companyId)) !== 'real') return;
    const userIds = (await problemRecipients(env, p.companyId)).filter((id) => id !== p.reporterId);
    if (userIds.length === 0) return;
    let reporter: string | null = null;
    if (p.reporterId != null) {
      // company-scope: the reporter's own user row by primary key.
      const u = await env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(p.reporterId).first<{ name: string | null }>();
      reporter = u?.name ?? null;
    }
    const notice = problemNotice({
      doNumber: p.doNumber, soDocNo: p.soDocNo, customer: p.customer, note: p.note, reporter, holds: p.holds,
      labels: p.kinds.map((k) => problemReasonLabel(k, p.reasons)),
    });
    await postPersonalNotice(env, { userIds, category: 'WARNING', source: `${PROBLEM_NOTICE_SOURCE}:${p.companyId ?? ""}:${p.issueId}`, expiresDays: 7, ...notice });
  } catch (e) {
    // eslint-disable-next-line no-console -- best-effort notice: the log is the trail
    console.error('[delivery-problem] notice not sent:', (e as Error).message);
  }
}

/** Settle one report, once. The update only lands on an unsettled report of
 *  the company, so two people pressing at once settle it once. */
export async function settleProblem(
  sb: Db,
  p: { companyId: number; id: string; resolution: 'counted' | 'rescheduled' | 'case_closed'; by: number | null; note: string | null; at: string },
): Promise<{ ok: true; row: ProblemIssueRow } | { ok: false; status: 409 | 500; error: string; reason: string }> {
  const { data, error } = await sb.from('delivery_issues')
    .update({ resolution: p.resolution, resolved_at: p.at, resolved_by: p.by, resolution_note: p.note })
    .eq('id', p.id).eq('company_id', p.companyId).is('resolution', null)
    .select('*').maybeSingle();
  if (error) return { ok: false, status: 500, error: 'save_failed', reason: error.message };
  if (!data) return { ok: false, status: 409, error: 'already_settled', reason: 'Someone already settled this report. Refresh the list.' };
  return { ok: true, row: data as ProblemIssueRow };
}

/** Service case completed: every unsettled Problem (a held report) linked to
 *  it counts as delivered from the completion. Reports made after delivery
 *  hold nothing and are left as they are. Returns the Problems it settled. */
export async function settleProblemsForCompletedCase(sb: Db, caseId: number, at: string): Promise<ProblemIssueRow[]> {
  // company-scope: the case id is the caller's own just-completed case; each
  // report's own company_id carries through to the invoice run after.
  const { data, error } = await sb.from('delivery_issues')
    .update({ resolution: 'case_closed', resolved_at: at, resolved_by: null, resolution_note: 'Service case completed' })
    .eq('assr_case_id', caseId).eq('holds_invoice', true).is('resolution', null)
    .select('*');
  if (error) throw new Error(error.message);
  return (data ?? []) as ProblemIssueRow[];
}

/** What has to be done before a delivery can be taken back from Delivered, in
 *  the words the office reads; null when nothing stands in the way. */
export function undeliverRefusal(unhandled: number, openCases: readonly string[]): string | null {
  const first = [
    unhandled > 0 ? 'mark it handled on Delivery Problems' : null,
    openCases.length > 0 ? `close Service Case ${openCases.join(', ')}` : null,
  ].filter(Boolean).join(' and ');
  return first ? `The crew reported a delivery issue on this order. First ${first}, then undo the delivery.` : null;
}

/** A delivery's reports, as taking it back from Delivered reads them. A report
 *  made after the goods arrived stands in the way until it is handled (marked
 *  handled, or its service case closed). A Problem says they did not arrive,
 *  so it never does; `counted` are the Problems whose decision made this
 *  delivery count, which the undo takes back (reopenCountedProblems). */
export async function undeliverReports(env: Env, sb: Db, p: { companyId: number; doId: string }):
  Promise<{ ok: true; refusal: string | null; counted: ProblemIssueRow[] } | { ok: false; reason: string }> {
  const { data, error } = await sb.from('delivery_issues').select('*').eq('delivery_order_id', p.doId).eq('company_id', p.companyId);
  if (error) return { ok: false, reason: error.message };
  const rows = (data ?? []) as ProblemIssueRow[];
  const open = rows.filter((r) => !r.holds_invoice && r.not_delivered !== true && r.resolution == null);
  const withCase = open.filter((r) => r.assr_case_id != null);
  let openCases: string[] = [];
  if (withCase.length > 0) {
    const ids = [...new Set(withCase.map((r) => Number(r.assr_case_id)))];
    try {
      // company-scope: the cases these company-scoped reports link to, by id.
      const res = await env.DB.prepare(
        `SELECT id, assr_no FROM assr_cases WHERE id IN (${ids.map(() => '?').join(',')}) AND archived_at IS NULL AND ${assrOpenStageSql()}`,
      ).bind(...ids).all<{ id: number; assr_no: string }>();
      openCases = res.results.map((r) => r.assr_no);
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
  }
  return {
    ok: true,
    refusal: undeliverRefusal(open.length - withCase.length, openCases),
    counted: rows.filter((r) => r.holds_invoice && (r.resolution === 'counted' || r.resolution === 'case_closed')),
  };
}

const decisionText = (r: ProblemIssueRow): string => {
  const what = r.resolution === 'case_closed' ? `service case ${r.assr_no ?? ''}`.trim() + ' completed' : 'counted as delivered';
  return `${what} on ${fmtDate(r.resolved_at)}${r.resolution === 'counted' && r.resolution_note ? ` ("${r.resolution_note}")` : ''}`;
};

/** The delivery was taken back, and with it the decision that counted its
 *  Problem: the report waits for Operation again. A decision left standing
 *  would let the next delivery count with no photo and date its invoice.
 *  `taken` says which decisions, for the delivery order's history. */
export async function reopenCountedProblems(sb: Db, p: { companyId: number; counted: readonly ProblemIssueRow[] }):
  Promise<{ ok: true; taken: string } | { ok: false; reason: string }> {
  const taken = p.counted.map(decisionText).join('; ');
  const { data, error } = await sb.from('delivery_issues')
    .update({ resolution: null, resolved_at: null, resolved_by: null, resolution_note: null })
    .in('id', p.counted.map((r) => r.id)).eq('company_id', p.companyId).in('resolution', ['counted', 'case_closed'])
    .select('id');
  if (error) return { ok: false, reason: error.message };
  if ((data ?? []).length < p.counted.length) return { ok: false, reason: 'it changed at the same moment' };
  return { ok: true, taken };
}
