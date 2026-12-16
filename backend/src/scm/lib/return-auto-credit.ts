// ----------------------------------------------------------------------------
// The delivery to invoice flow's money back (owner 2026-12-08, 「系统自动开」):
// a delivery return that brings back goods already on an issued sales invoice
// gets a credit note by itself, at what that invoice charged for them, posted
// and knocked off that invoice. What the invoice no longer owes stays with the
// customer and is taken by the order's next invoice.
//
// Not at save (owner 2026-12-09, 「等3天再开」): the daily run raises it once
// the return is RETURN_CREDIT_WAIT_DAYS days old, so a return keyed wrong is
// fixed or cancelled on its own in that time, with no note to cancel first.
// Finance may still raise the note by hand earlier; the run then has nothing
// left to credit.
//
// Only while the company's flow is on (acc_company_settings), and only for a
// return dated on or after its start day: before it, Finance raises the note
// by hand from the return, as it always has. Each run credits only the units
// no live note credits yet (cn-from-return.ts), so a second run, a hand-made
// note and the database's own over-credit guard never stack. A return whose
// note a person cancelled is left to Finance (owner 2026-12-16).
// ----------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout scm/lib */
import { companiesWithFlowOn, loadDeliveryInvoiceFlow } from './delivery-invoice-settings';
import { flowActiveOn } from './delivery-invoice-flow';
import { lineCapSen, loadReturnCredit, type PricedReturnLine } from './cn-from-return';
import { absorbsOrderDeposit } from './si-order-deposit';
import { companyCodeById } from './doc-no';
import { docPrefixForCode } from './companyScope';
import { todayMyt } from './my-time';
import { shiftIsoDay } from '../shared/payment-slip-date';
import { insertCreditNote, postCreditNote } from '../../acc/credit-notes';
import { carryOutPlan, checkKnockOff, customerParty, writePlan, type CreditTarget } from '../../acc/credit-note-allocations';
import { sisOwing } from '../../acc/credit-note-si';
import { resolveRoles } from '../../acc/rules';

type Db = any;

export type ReturnCreditGroup = {
  invoiceId: string;
  lines: Array<{ returnItemId: string; qty: number; amountSen: number; description: string | null }>;
  totalSen: number;
};

/** The returned units still to credit, one group per invoice that billed them:
    each line at that invoice's price per unit, to the sen. A line never
    invoiced, already credited in full, or billed at RM 0 (a gift) is left out.
    A line billed by several invoices goes with `preferred` when that is one of
    them, else with the first. */
export function planReturnCredits(lines: readonly PricedReturnLine[], preferred: string | null): ReturnCreditGroup[] {
  const groups = new Map<string, ReturnCreditGroup>();
  for (const l of lines) {
    if (l.unitSen === null || l.remainingQty <= 0 || l.invoiceIds.length === 0) continue;
    const amountSen = lineCapSen(l.unitSen, l.remainingQty);
    if (amountSen <= 0) continue;
    const invoiceId = preferred && l.invoiceIds.includes(preferred) ? preferred : l.invoiceIds[0]!;
    const g = groups.get(invoiceId) ?? { invoiceId, lines: [], totalSen: 0 };
    const name = [l.itemCode, l.description].filter((s) => s && s.trim()).join(' ').trim();
    g.lines.push({ returnItemId: l.returnItemId, qty: l.remainingQty, amountSen, description: name || null });
    g.totalSen += amountSen;
    groups.set(invoiceId, g);
  }
  return [...groups.values()];
}

/** The note's date: the return's own day, never a day still to come. */
export function returnNoteDate(returnDate: string | null, today: string): string {
  const day = typeof returnDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(returnDate) ? returnDate.slice(0, 10) : null;
  return day !== null && day <= today ? day : today;
}

export type ReturnAutoCreditResult =
  | { ok: true; status: 'flow_off' | 'cancelled' | 'nothing_to_credit' | 'note_cancelled' }
  | { ok: true; status: 'credited'; notes: Array<{ noteNumber: string; invoiceNumber: string; totalSen: number; posted: boolean; appliedSen: number; problem: string | null }> }
  | { ok: false; reason: string };

/** Credit what a return brought back of the invoiced goods (see the header). */
export async function autoCreditReturn(
  sb: Db,
  p: { companyId: number; returnId: string; actor: string | null },
): Promise<ReturnAutoCreditResult> {
  const today = todayMyt();
  const flow = await loadDeliveryInvoiceFlow(sb, p.companyId);
  if (!flow.ok) return { ok: false, reason: `flow settings: ${flow.reason}` };
  const { data: hdr, error: hErr } = await sb.from('delivery_returns').select('return_date')
    .eq('company_id', p.companyId).eq('id', p.returnId).maybeSingle();
  if (hErr) return { ok: false, reason: `delivery_returns: ${hErr.message}` };
  if (!hdr) return { ok: false, reason: 'the return is not in this company' };
  const noteDate = returnNoteDate((hdr as { return_date: string | null }).return_date ?? null, today);
  if (!flowActiveOn(flow.settings, noteDate)) return { ok: true, status: 'flow_off' };

  const loaded = await loadReturnCredit(sb, p.companyId, p.returnId, null);
  if (!loaded.ok) return { ok: false, reason: loaded.reason };
  const credit = loaded.value;
  if (String(credit.ret.status).toUpperCase() === 'CANCELLED') return { ok: true, status: 'cancelled' };
  const groups = planReturnCredits(credit.lines, credit.invoice?.id ?? null);
  if (groups.length === 0) return { ok: true, status: 'nothing_to_credit' };
  if (credit.cancelledNotes.length > 0) return { ok: true, status: 'note_cancelled' };

  const sis = await sisOwing(sb, p.companyId, groups.map((g) => g.invoiceId));
  if (!sis.ok) return { ok: false, reason: `sales invoices: ${sis.reason}` };
  const code = await companyCodeById(sb, p.companyId);
  if (!code) return { ok: false, reason: `company ${p.companyId} has no code to number under` };
  const roles = await resolveRoles(sb, p.companyId);

  const notes: Array<{ noteNumber: string; invoiceNumber: string; totalSen: number; posted: boolean; appliedSen: number; problem: string | null }> = [];
  for (const g of groups) {
    const si = sis.value.get(g.invoiceId);
    if (!si) continue;
    const party = { code: si.customer.code, name: si.customer.name };
    const takeSen = absorbsOrderDeposit(si.status) ? Math.min(g.totalSen, si.owedSen) : 0;
    let plan: CreditTarget[] = takeSen > 0 ? [{ kind: 'SI', id: g.invoiceId, amountSen: takeSen }] : [];
    if (plan.length > 0) {
      const checked = await checkKnockOff(sb, { companyId: p.companyId, label: 'This note', party: customerParty(party), totalSen: g.totalSen, posted: false, targets: plan, current: new Map() });
      if (!checked.ok) plan = [];
    }
    const raised = await insertCreditNote(sb, {
      companyId: p.companyId,
      docPrefix: docPrefixForCode(code),
      kind: 'CN',
      party,
      soDocNo: si.soDocNo,
      salesInvoiceId: g.invoiceId,
      deliveryReturnId: credit.ret.id,
      sourceDocNo: credit.ret.return_number,
      noteDate,
      reason: `Auto: goods back on ${credit.ret.return_number} (delivery to invoice flow)`,
      lines: g.lines.map((l) => ({ description: l.description, code: roles.SALES_RETURNS, amountSen: l.amountSen, returnItemId: l.returnItemId, qty: l.qty })),
      createdBy: p.actor,
    });
    if (!raised.ok) {
      if (/over_return_credit/.test(raised.reason)) continue;
      return { ok: false, reason: `credit note for ${si.number}: ${raised.reason}` };
    }
    const note = raised.note;
    const noteNumber = String(note.note_number);
    if (plan.length > 0) {
      const written = await writePlan(sb, { companyId: p.companyId, noteId: String(note.id), targets: plan, actor: p.actor });
      if (!written.ok) {
        notes.push({ noteNumber, invoiceNumber: si.number, totalSen: g.totalSen, posted: false, appliedSen: 0, problem: `knock-off not saved: ${written.reason}` });
        continue;
      }
    }
    const posted = await postCreditNote(sb, { companyId: p.companyId, note, actor: p.actor });
    if (!posted.ok) {
      notes.push({ noteNumber, invoiceNumber: si.number, totalSen: g.totalSen, posted: false, appliedSen: 0, problem: `not posted: ${posted.reason}` });
      continue;
    }
    let appliedSen = 0;
    let problem: string | null = null;
    if (posted.status === 'posted' && plan.length > 0) {
      const done = await carryOutPlan(sb, { companyId: p.companyId, note: { ...note, status: 'POSTED' } });
      if (done.ok) appliedSen = done.applied.reduce((s, a) => s + a.appliedSen, 0);
      else problem = `knock-off did not run: ${done.reason}`;
    }
    notes.push({ noteNumber, invoiceNumber: si.number, totalSen: g.totalSen, posted: true, appliedSen, problem });
  }
  return notes.length === 0 ? { ok: true, status: 'nothing_to_credit' } : { ok: true, status: 'credited', notes };
}

/** One return's step of the daily run: never throws. */
export async function autoCreditReturnBestEffort(
  sb: Db,
  p: { companyId: number | null; returnId: string; actor: string | null },
): Promise<ReturnAutoCreditResult | null> {
  if (p.companyId == null) return null;
  try {
    const r = await autoCreditReturn(sb, { companyId: p.companyId, returnId: p.returnId, actor: p.actor });
    /* eslint-disable-next-line no-console -- best-effort hook: the log is the trail */
    if (!r.ok) console.error(`[return-auto-credit] ${p.returnId} did not run:`, r.reason);
    else if (r.status === 'credited') {
      /* eslint-disable-next-line no-console -- best-effort hook: the log is the trail */
      for (const n of r.notes) if (n.problem) console.error(`[return-auto-credit] ${n.noteNumber} for ${n.invoiceNumber}:`, n.problem);
    }
    return r;
  } catch (e) {
    /* eslint-disable-next-line no-console -- best-effort hook: the log is the trail */
    console.error(`[return-auto-credit] ${p.returnId} threw:`, e);
    return null;
  }
}

/** Days a saved return waits before the daily run raises its credit note. */
export const RETURN_CREDIT_WAIT_DAYS = 3;

/** How far back past the wait the daily run looks. A return older than that
 *  with no note yet shows "Awaiting credit note" on its page, for Finance. */
export const RETURN_CREDIT_LOOKBACK_DAYS = 60;

const SWEEP_RETURNS_PER_COMPANY = 100;

/** The saved days (MYT) whose returns the run on `today` credits: a return
 *  saved on day D is due from D + RETURN_CREDIT_WAIT_DAYS. */
export function returnCreditWindow(today: string): { fromDay: string; throughDay: string } {
  const throughDay = shiftIsoDay(today, -RETURN_CREDIT_WAIT_DAYS);
  return { fromDay: shiftIsoDay(throughDay, -RETURN_CREDIT_LOOKBACK_DAYS), throughDay };
}

/** The live returns due on `today` in each company whose flow is on, oldest
 *  first, at most SWEEP_RETURNS_PER_COMPANY a company (the rest wait a day). */
export async function dueReturnsForCredit(sb: Db, today: string):
  Promise<{ companies: number; due: Array<{ companyId: number; returnId: string }>; failed: number }> {
  const { fromDay, throughDay } = returnCreditWindow(today);
  const out = { companies: 0, due: [] as Array<{ companyId: number; returnId: string }>, failed: 0 };
  for (const co of await companiesWithFlowOn(sb, today)) {
    out.companies += 1;
    const { data, error } = await sb.from('delivery_returns').select('id')
      .eq('company_id', co.companyId).neq('status', 'CANCELLED')
      .gte('created_at', `${fromDay}T00:00:00+08:00`)
      .lt('created_at', `${shiftIsoDay(throughDay, 1)}T00:00:00+08:00`)
      .order('created_at', { ascending: true }).limit(SWEEP_RETURNS_PER_COMPANY);
    if (error) { out.failed += 1; continue; }
    for (const r of (data ?? []) as Array<{ id: string }>) out.due.push({ companyId: co.companyId, returnId: String(r.id) });
  }
  return out;
}

/** The daily run (10:00 MYT, after the invoice run): each due return gets the
 *  credit note for the invoiced units no note credits yet. */
export async function sweepReturnCredits(sb: Db, today: string):
  Promise<{ companies: number; returns: number; credited: string[]; failed: number }> {
  const found = await dueReturnsForCredit(sb, today);
  const out = { companies: found.companies, returns: 0, credited: [] as string[], failed: found.failed };
  for (const d of found.due) {
    out.returns += 1;
    const r = await autoCreditReturnBestEffort(sb, { companyId: d.companyId, returnId: d.returnId, actor: null });
    if (!r || !r.ok) out.failed += 1;
    else if (r.status === 'credited') out.credited.push(...r.notes.map((n) => n.noteNumber));
  }
  return out;
}
