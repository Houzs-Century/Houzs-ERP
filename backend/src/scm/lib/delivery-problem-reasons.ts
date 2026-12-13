// ----------------------------------------------------------------------------
// delivery-problem-reasons — the list a driver ticks when he presses Problem
// (owner 2026-12-08: 「跟着 setting 去选」). One list per company, kept in
// scm.delivery_problem_reasons and edited by Operation in Settings. A company
// that never saved a list reads the built-in one. A reason is never deleted,
// only switched off, so an old report keeps its words; a report stores the
// reason's code, so renaming a reason renames it on old reports too.
// ----------------------------------------------------------------------------

import { DELIVERY_ISSUE_KINDS, DELIVERY_ISSUE_NOTE_MAX } from '../shared/delivery-issue-kinds';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout scm/lib */
type Db = any;

export type ProblemReason = { code: string; label: string; needsNote: boolean; active: boolean; sortOrder: number };

/** The built-in list: the five "Delivered with issue" kinds plus the ones a
 *  stop that did not go through (Problem / Not delivered) needs. */
export const DEFAULT_PROBLEM_REASONS: readonly ProblemReason[] = [
  ...DELIVERY_ISSUE_KINDS.filter((k) => k.value !== 'other').map((k, i) => ({
    code: k.value, label: k.label, needsNote: false, active: true, sortOrder: (i + 1) * 10,
  })),
  { code: 'not_delivered', label: 'Not delivered, goods back on lorry', needsNote: false, active: true, sortOrder: 50 },
  { code: 'customer_not_home', label: 'Customer not home', needsNote: false, active: true, sortOrder: 60 },
  { code: 'refused_delivery', label: 'Customer refused the delivery', needsNote: false, active: true, sortOrder: 70 },
  { code: 'no_access', label: 'Cannot reach the site (road, lift or parking)', needsNote: false, active: true, sortOrder: 80 },
  { code: 'other', label: 'Other', needsNote: true, active: true, sortOrder: 90 },
];

/** The re-attempt date a not-delivered report may carry: absent = null; a
 *  date before today (MYT) is refused. */
export function parseReattemptDate(body: unknown, today: string):
  | { ok: true; value: string | null }
  | { ok: false; error: string; reason: string } {
  const v = (body && typeof body === 'object' ? body : {}) as { reattemptDate?: unknown };
  if (v.reattemptDate == null || v.reattemptDate === '') return { ok: true, value: null };
  const d = typeof v.reattemptDate === 'string' ? v.reattemptDate : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)))
    return { ok: false, error: 'invalid_reattempt_date', reason: 'The re-attempt date is not a date.' };
  if (d < today) return { ok: false, error: 'reattempt_date_past', reason: 'The re-attempt date cannot be before today.' };
  return { ok: true, value: d };
}

export const PROBLEM_REASON_LABEL_MAX = 80;
const CODE_RE = /^[a-z0-9_]{1,40}$/;

type ReasonRow = { code: string; label: string; needs_note: boolean; active: boolean; sort_order: number };

const fromRow = (r: ReasonRow): ProblemReason => ({
  code: r.code, label: r.label, needsNote: !!r.needs_note, active: !!r.active, sortOrder: Number(r.sort_order) || 0,
});

/** The company's list, oldest order first; the built-in list when it has none. */
export async function loadProblemReasons(sb: Db, companyId: number):
  Promise<{ ok: true; reasons: ProblemReason[]; custom: boolean } | { ok: false; reason: string }> {
  const { data, error } = await sb.from('delivery_problem_reasons')
    .select('code, label, needs_note, active, sort_order')
    .eq('company_id', companyId)
    .order('sort_order').order('code');
  if (error) return { ok: false, reason: error.message };
  const rows = (data ?? []) as ReasonRow[];
  if (rows.length === 0) return { ok: true, reasons: DEFAULT_PROBLEM_REASONS.map((r) => ({ ...r })), custom: false };
  return { ok: true, reasons: rows.map(fromRow), custom: true };
}

/** The words for a stored code: the company's list first, the built-in list,
 *  then the code itself. */
export function problemReasonLabel(code: string, reasons: readonly ProblemReason[]): string {
  return reasons.find((r) => r.code === code)?.label
    ?? DEFAULT_PROBLEM_REASONS.find((r) => r.code === code)?.label
    ?? code;
}

/** A driver's ticks against the live list: at least one, only switched-on
 *  reasons, and a note when a ticked reason needs one. */
export function parseProblemReport(body: unknown, reasons: readonly ProblemReason[]):
  | { ok: true; value: { kinds: string[]; note: string | null } }
  | { ok: false; error: string; reason: string } {
  const b = (body && typeof body === 'object' ? body : {}) as { kinds?: unknown; note?: unknown };
  const raw = Array.isArray(b.kinds) ? b.kinds : [];
  const live = reasons.filter((r) => r.active);
  const known = new Set(live.map((r) => r.code));
  if (raw.some((k) => typeof k !== 'string' || !known.has(k))) {
    return { ok: false, error: 'invalid_kind', reason: 'Unknown problem type. Refresh the app and try again.' };
  }
  const kinds = live.map((r) => r.code).filter((c) => raw.includes(c));
  if (kinds.length === 0) return { ok: false, error: 'kind_required', reason: 'Tick at least one problem.' };
  const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, DELIVERY_ISSUE_NOTE_MAX) : null;
  const needing = live.filter((r) => r.needsNote && kinds.includes(r.code));
  if (needing.length > 0 && !note) {
    return { ok: false, error: 'note_required', reason: `Describe the problem when you tick "${needing[0].label}".` };
  }
  return { ok: true, value: { kinds, note } };
}

/** A code for a new reason, from its words, unique in the list. */
export function codeForNewReason(label: string, taken: ReadonlySet<string>): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'reason';
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const c = `${base}_${i}`.slice(0, 40);
    if (!taken.has(c)) return c;
  }
  return `reason_${Date.now()}`.slice(0, 40);
}

export type ReasonEdit = { code: string | null; label: string; needsNote: boolean; active: boolean };

/** Check an edited list before it is saved. Codes of existing reasons are
 *  kept; a new reason (code null) gets one from its words. Nothing can be
 *  removed: a reason missing from the edit is kept, switched off. */
export function planReasonSave(current: readonly ProblemReason[], edits: unknown):
  | { ok: true; rows: ProblemReason[] }
  | { ok: false; reason: string } {
  if (!Array.isArray(edits) || edits.length === 0) return { ok: false, reason: 'The list needs at least one reason.' };
  if (edits.length > 40) return { ok: false, reason: 'At most 40 reasons.' };
  const taken = new Set(current.map((r) => r.code));
  const seenLabels = new Set<string>();
  const seenCodes = new Set<string>();
  const rows: ProblemReason[] = [];
  for (const [i, e] of edits.entries()) {
    const x = (e && typeof e === 'object' ? e : {}) as Partial<ReasonEdit>;
    const label = typeof x.label === 'string' ? x.label.trim() : '';
    if (!label) return { ok: false, reason: `Reason ${i + 1} has no words.` };
    if (label.length > PROBLEM_REASON_LABEL_MAX) return { ok: false, reason: `"${label.slice(0, 20)}..." is longer than ${PROBLEM_REASON_LABEL_MAX} characters.` };
    const key = label.toLowerCase();
    if (seenLabels.has(key)) return { ok: false, reason: `"${label}" is in the list twice.` };
    seenLabels.add(key);
    let code: string;
    if (typeof x.code === 'string' && x.code) {
      if (!CODE_RE.test(x.code) || !taken.has(x.code)) return { ok: false, reason: `Unknown reason "${label}". Refresh and try again.` };
      code = x.code;
    } else {
      code = codeForNewReason(label, taken);
      taken.add(code);
    }
    if (seenCodes.has(code)) return { ok: false, reason: `"${label}" is in the list twice.` };
    seenCodes.add(code);
    rows.push({ code, label, needsNote: !!x.needsNote, active: x.active !== false, sortOrder: (i + 1) * 10 });
  }
  for (const r of current) {
    if (!seenCodes.has(r.code)) rows.push({ ...r, active: false, sortOrder: (rows.length + 1) * 10 });
  }
  if (!rows.some((r) => r.active)) return { ok: false, reason: 'Keep at least one reason switched on.' };
  return { ok: true, rows };
}

/** Write the whole list (one upsert keyed by company + code). */
export async function saveProblemReasons(sb: Db, companyId: number, rows: readonly ProblemReason[], actor: string | null):
  Promise<{ ok: true } | { ok: false; reason: string }> {
  const now = new Date().toISOString();
  const { error } = await sb.from('delivery_problem_reasons').upsert(
    rows.map((r) => ({
      company_id: companyId, code: r.code, label: r.label, needs_note: r.needsNote, active: r.active,
      sort_order: r.sortOrder, updated_at: now, updated_by: actor,
    })),
    { onConflict: 'company_id,code' },
  );
  if (error) return { ok: false, reason: error.message };
  return { ok: true };
}
