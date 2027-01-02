import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { DELIVERY_ISSUES_KEY } from './delivery-issue-queries';
import { DELIVERY_ISSUE_KINDS } from './delivery-issue-kinds';
import { writeFailed } from './mutation-error';

/** One line of the company's Problem list (Settings, Delivery problem reasons). */
export type ProblemReasonView = { code: string; label: string; needsNote: boolean; active: boolean; sortOrder: number };

/** The delivery to invoice switch as the server reads it today. */
export type DeliveryInvoiceFlowView = { enabled: boolean; fromDate: string | null; activeToday: boolean };

export type DeliveryProblemConfig = {
  flow: DeliveryInvoiceFlowView;
  reasons: ProblemReasonView[];
  customReasons: boolean;
  canSettle: boolean;
  canEditReasons: boolean;
  canSwitch: boolean;
};

export type DeliveryProblemState = 'decide' | 'waiting_case' | 'handled';
export type DeliveryProblemResolution = 'counted' | 'rescheduled' | 'case_closed';

export type DeliveryProblem = {
  id: string;
  state: DeliveryProblemState;
  holdsInvoice: boolean;
  notDelivered: boolean;
  reattemptDate: string | null;
  doId: string | null;
  doNumber: string | null;
  doStatus: string | null;
  soDocNo: string | null;
  customer: string | null;
  kinds: string[];
  labels: string[];
  note: string | null;
  photoCount: number;
  reportedAt: string;
  reportedBy: string | null;
  caseId: number | null;
  caseNo: string | null;
  caseStage: string | null;
  resolution: DeliveryProblemResolution | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
  invoiceNumbers: string[];
};

export type NoPhotoDelivery = { doId: string; doNumber: string | null; soDocNo: string | null; customer: string | null; deliveredDay: string | null };

/** A delivery whose day has passed with nobody pressing Delivered (owner 2027-01-02). */
export type UnpressedDelivery = {
  doId: string;
  doNumber: string | null;
  soDocNo: string | null;
  customer: string | null;
  status: string;
  dueDay: string;
  amountSen: number;
  driver: string | null;
  lorryPlate: string | null;
  transporter: string | null;
  ownLorry: boolean;
};

export type DeliveryProblemList = {
  problems: DeliveryProblem[]; noPhoto: NoPhotoDelivery[]; unpressed: UnpressedDelivery[]; flow: DeliveryInvoiceFlowView; canSettle: boolean;
};

export const DELIVERY_PROBLEMS_KEY = ['delivery-problems'] as const;
export const DELIVERY_PROBLEMS_POLL_MS = 60_000;

/** The built-in list a company reads until Operation saves its own (the server's DEFAULT_PROBLEM_REASONS). */
export const DEFAULT_PROBLEM_REASONS: readonly ProblemReasonView[] = [
  ...DELIVERY_ISSUE_KINDS.filter((k) => k.value !== 'other').map((k, i) => ({
    code: k.value as string, label: k.label as string, needsNote: false, active: true, sortOrder: (i + 1) * 10,
  })),
  { code: 'not_delivered', label: 'Not delivered, goods back on lorry', needsNote: false, active: true, sortOrder: 50 },
  { code: 'customer_not_home', label: 'Customer not home', needsNote: false, active: true, sortOrder: 60 },
  { code: 'refused_delivery', label: 'Customer refused the delivery', needsNote: false, active: true, sortOrder: 70 },
  { code: 'no_access', label: 'Cannot reach the site (road, lift or parking)', needsNote: false, active: true, sortOrder: 80 },
  { code: 'other', label: 'Other', needsNote: true, active: true, sortOrder: 90 },
];

/** Every Problem read and the issue lists share a refresh: a report or a decision shows everywhere. */
export function invalidateDeliveryProblems(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: DELIVERY_PROBLEMS_KEY }),
    qc.invalidateQueries({ queryKey: DELIVERY_ISSUES_KEY }),
  ]);
}

/** The switch, the Problem list and what the caller may do. `enabled` false for a caller with no company yet. */
export function useDeliveryProblemConfig(enabled: boolean) {
  return useQuery({
    queryKey: [...DELIVERY_PROBLEMS_KEY, 'config'],
    queryFn: () => authedFetch<DeliveryProblemConfig>('/delivery-problems/config'),
    enabled,
    staleTime: 60_000,
  });
}

/** The office's "Delivered on" box: the day it opens with (null = the delivery's day has passed, so a person says),
 *  the first and last day it takes, and the first day a sales invoice follows by itself (null = the flow is off). */
export type DeliveredOnBox = { day: string | null; min: string | null; max: string; invoiceFrom: string | null };

/** One delivery's company's switch and Problem list: the crew reads it with its POD, the office here.
 *  `deliveredOn` null = the crew: it presses at the door, so the day is today. */
export type DoProblemFlowView = { activeToday: boolean; reasons: ProblemReasonView[]; deliveredOn: DeliveredOnBox | null };

export function useDoProblemFlow(doRef: string | null) {
  return useQuery({
    queryKey: [...DELIVERY_PROBLEMS_KEY, 'do-flow', doRef ?? ''],
    queryFn: () => authedFetch<DoProblemFlowView>(`/delivery-orders-mfg/${encodeURIComponent(doRef ?? '')}/problem-flow`),
    enabled: !!doRef,
    staleTime: 60_000,
  });
}

/** True only when the server says the flow runs today: an unread or failed config keeps the old screen. */
export const problemFlowActive = (config: DeliveryProblemConfig | undefined): boolean => config?.flow.activeToday === true;

/** The reasons a driver may tick now, in the list's order. */
export const activeProblemReasons = (reasons: readonly ProblemReasonView[]): ProblemReasonView[] =>
  reasons.filter((r) => r.active).sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));

export function useDeliveryProblems(state: 'open' | 'done') {
  return useQuery({
    queryKey: [...DELIVERY_PROBLEMS_KEY, 'list', state],
    queryFn: () => authedFetch<DeliveryProblemList>(`/delivery-problems?state=${state}`),
    staleTime: 20_000,
    refetchInterval: DELIVERY_PROBLEMS_POLL_MS,
  });
}

export type CountDeliveredResult = { ok: true; invoiceNumber: string | null; invoiceStatus: string | null };

const post = <T,>(path: string, body: unknown) => authedFetch<T>(path, { method: 'POST', body: JSON.stringify(body) });
const put = <T,>(path: string, body: unknown) => authedFetch<T>(path, { method: 'PUT', body: JSON.stringify(body) });

export function useCountProblemDelivered() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: { id: string; note: string | null }) =>
      post<CountDeliveredResult>(`/delivery-problems/${encodeURIComponent(p.id)}/count-delivered`, { note: p.note }),
    onError: writeFailed,
    onSettled: () => { void invalidateDeliveryProblems(qc); },
  });
}

export function useMarkProblemRescheduled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: { id: string; note: string | null }) =>
      post<{ ok: true }>(`/delivery-problems/${encodeURIComponent(p.id)}/rescheduled`, { note: p.note }),
    onError: writeFailed,
    onSettled: () => { void invalidateDeliveryProblems(qc); },
  });
}

export function useSaveProblemReasons() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (reasons: ReadonlyArray<{ code: string | null; label: string; needsNote: boolean; active: boolean }>) =>
      put<DeliveryProblemConfig>('/delivery-problems/reasons', { reasons }),
    onSuccess: (config) => { qc.setQueryData([...DELIVERY_PROBLEMS_KEY, 'config'], config); },
    onError: writeFailed,
    onSettled: () => { void invalidateDeliveryProblems(qc); },
  });
}

export function useSaveDeliveryInvoiceFlow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: { enabled: boolean; fromDate: string | null }) => put<DeliveryProblemConfig>('/delivery-problems/flow', p),
    onSuccess: (config) => { qc.setQueryData([...DELIVERY_PROBLEMS_KEY, 'config'], config); },
    onError: writeFailed,
    onSettled: () => { void invalidateDeliveryProblems(qc); },
  });
}

export type ProblemTone = 'green' | 'blue' | 'orange' | 'amber';

/** The chip a report wears in the list, desktop and phone. */
export function problemChip(p: Pick<DeliveryProblem, 'state' | 'holdsInvoice' | 'notDelivered' | 'resolution'>): { tone: ProblemTone; text: string } {
  if (p.state === 'handled') return { tone: 'green', text: p.resolution === 'rescheduled' ? 'Rescheduled' : 'Done' };
  if (p.state === 'waiting_case') return { tone: 'blue', text: 'Waiting for service case' };
  if (p.holdsInvoice) return { tone: 'orange', text: 'Not delivered: decide' };
  return p.notDelivered ? { tone: 'orange', text: 'Not delivered' } : { tone: 'amber', text: 'Reported after delivery' };
}

/** What Operation may press on a report. Reschedule only for a delivery that
 *  did not happen; a complaint after delivery is handled or gets a case. */
export function problemActions(p: Pick<DeliveryProblem, 'state' | 'holdsInvoice' | 'caseId'>, canSettle: boolean, canCase: boolean) {
  const open = p.state !== 'handled';
  return {
    count: open && canSettle,
    openCase: open && canCase && p.caseId === null,
    reschedule: open && canSettle && p.holdsInvoice,
  };
}

/** The first way Delivery Problems is grouped: what happened to the delivery. */
export type ProblemSituation = 'not_delivered' | 'after_delivery' | 'waiting_case';

/** The groups of Delivery Problems in their order, desktop and phone (owner 2026-12-18: by what happened, then by problem). */
export const PROBLEM_SITUATIONS: ReadonlyArray<{ key: ProblemSituation; title: string; hint: string }> = [
  { key: 'not_delivered', title: 'Not delivered', hint: 'The delivery did not go through.' },
  { key: 'after_delivery', title: 'Reported after delivery', hint: 'The goods were delivered, then a problem was reported.' },
  { key: 'waiting_case', title: 'Waiting for service case', hint: 'A service case is open. When it is completed, the report moves to Decided by itself.' },
];

/** Which group a report sits in. */
export function problemSituation(p: Pick<DeliveryProblem, 'state' | 'holdsInvoice' | 'notDelivered'>): ProblemSituation {
  if (p.state === 'waiting_case') return 'waiting_case';
  return p.holdsInvoice || p.notDelivered ? 'not_delivered' : 'after_delivery';
}

/** One group of Delivery Problems: a situation, then its reports by problem. */
export type ProblemGroup = {
  key: ProblemSituation;
  title: string;
  hint: string;
  count: number;
  byProblem: Array<{ code: string; label: string; problems: DeliveryProblem[] }>;
};

/** The list grouped by what happened, then by problem in the Problem list's order. A report with
 *  several problems sits once, under the first of them in that order, and its card names them all.
 *  `reasons` null (the list not read yet) keeps the order the reports came in. */
export function groupDeliveryProblems(problems: readonly DeliveryProblem[], reasons: readonly ProblemReasonView[] | null): ProblemGroup[] {
  const rank = new Map((reasons ?? []).map((r) => [r.code, r.sortOrder] as const));
  const rankOf = (code: string) => rank.get(code) ?? Number.MAX_SAFE_INTEGER;
  const firstProblem = (p: DeliveryProblem): { code: string; label: string } => {
    if (p.kinds.length === 0) return { code: '', label: 'No problem picked' };
    const [first] = p.kinds
      .map((code, i) => ({ code, label: p.labels[i] ?? code, i }))
      .sort((a, b) => rankOf(a.code) - rankOf(b.code) || a.i - b.i);
    return { code: first.code, label: first.label };
  };
  return PROBLEM_SITUATIONS.flatMap((s) => {
    const mine = problems.filter((p) => problemSituation(p) === s.key);
    if (!mine.length) return [];
    const subs = new Map<string, { code: string; label: string; problems: DeliveryProblem[] }>();
    for (const p of mine) {
      const first = firstProblem(p);
      const sub = subs.get(first.code);
      if (sub) sub.problems.push(p);
      else subs.set(first.code, { ...first, problems: [p] });
    }
    return [{ ...s, count: mine.length, byProblem: [...subs.values()].sort((a, b) => rankOf(a.code) - rankOf(b.code)) }];
  });
}

/** The deliveries nobody pressed Delivered on, of one transporter. */
export type UnpressedGroup = { carrier: string; amountSen: number; rows: UnpressedDelivery[] };

const NO_TRANSPORTER = 'No transporter set';

/** What these orders are worth, none of it invoiced. */
export const unpressedTotalSen = (rows: readonly UnpressedDelivery[]): number => rows.reduce((sum, r) => sum + r.amountSen, 0);

/** Grouped by who was to deliver them, so each transporter is asked once: the one
 *  with the most first, deliveries with no transporter last. Desktop and phone. */
export function groupUnpressed(rows: readonly UnpressedDelivery[]): UnpressedGroup[] {
  const groups = new Map<string, UnpressedDelivery[]>();
  for (const r of rows) {
    const carrier = r.ownLorry ? 'Own lorry' : r.transporter ?? NO_TRANSPORTER;
    groups.set(carrier, [...(groups.get(carrier) ?? []), r]);
  }
  const last = (g: UnpressedGroup) => Number(g.carrier === NO_TRANSPORTER);
  return [...groups].map(([carrier, of]) => ({ carrier, amountSen: unpressedTotalSen(of), rows: of })).sort((a, b) => last(a) - last(b) || b.rows.length - a.rows.length || a.carrier.localeCompare(b.carrier));
}

/** Nothing at all waits for Operation: no report, no delivery without a photo, none left unpressed. */
export const nothingToDecide = (l: Pick<DeliveryProblemList, 'problems' | 'noPhoto' | 'unpressed'>): boolean =>
  l.problems.length + l.noPhoto.length + l.unpressed.length === 0;

/** Who was to deliver it, under the customer. */
export const unpressedCrew = (d: Pick<UnpressedDelivery, 'driver' | 'lorryPlate'>): string =>
  [d.driver, d.lorryPlate].filter(Boolean).join(' · ') || 'No driver or lorry set';

/** The list's words, desktop and phone. */
export const UNPRESSED_HEADING = 'Day passed, not marked delivered';
export const UNPRESSED_HINT = 'Nobody pressed Delivered on these, so their orders are not invoiced. If it was delivered, give the day and the photos here: the invoice follows once the whole order is delivered. If it was not, press Problem.';
export const UNPRESSED_OPEN = 'Delivered or Problem';

/** What a report says happened, for the list and the history. */
export function problemOutcome(p: Pick<DeliveryProblem, 'resolution' | 'state' | 'caseNo' | 'invoiceNumbers'>): string {
  if (p.resolution === 'counted') return p.invoiceNumbers.length ? `Counted as delivered, invoiced on ${p.invoiceNumbers.join(', ')}` : 'Counted as delivered';
  if (p.resolution === 'case_closed') return p.invoiceNumbers.length ? `Service case completed, invoiced on ${p.invoiceNumbers.join(', ')}` : 'Service case completed';
  if (p.resolution === 'rescheduled') return 'Rescheduled: the delivery order was cancelled';
  if (p.state === 'waiting_case') return `Waiting for service case ${p.caseNo ?? ''}`.trim();
  if (p.state === 'handled') return p.caseNo ? `Service case ${p.caseNo} opened` : 'Handled';
  return 'Waiting for Operation';
}
