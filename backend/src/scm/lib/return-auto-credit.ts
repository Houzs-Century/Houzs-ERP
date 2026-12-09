// ----------------------------------------------------------------------------
// The delivery to invoice flow's money back (owner 2026-12-08, 「系统自动开」):
// a delivery return that brings back goods already on an issued sales invoice
// raises a credit note by itself, at what that invoice charged for them, posts
// it, and knocks it off that invoice. What the invoice no longer owes stays
// with the customer and is taken by the order's next invoice.
//
// Only while the company's flow is on (acc_company_settings), and only for a
// return dated on or after its start day: before it, Finance raises the note
// by hand from the return, as it always has. Each run credits only the units
// no live note credits yet (cn-from-return.ts), so a second run, a hand-made
// note and the database's own over-credit guard never stack.
// ----------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout scm/lib */
import { loadDeliveryInvoiceFlow } from './delivery-invoice-settings';
import { flowActiveOn } from './delivery-invoice-flow';
import { lineCapSen, loadReturnCredit, type PricedReturnLine } from './cn-from-return';
import { absorbsOrderDeposit } from './si-order-deposit';
import { companyCodeById } from './doc-no';
import { docPrefixForCode } from './companyScope';
import { todayMyt } from './my-time';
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
  | { ok: true; status: 'flow_off' | 'cancelled' | 'nothing_to_credit' }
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
    /* The knock-off: as much as the invoice still owes; the rest stays with
       the customer. A plan the check refuses is left out — the note still
       stands, as credit the customer holds. */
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
      /* Another note took these units first (the database's over-credit guard). */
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

/** The hook a return's save calls: never throws, never refuses the return. */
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
