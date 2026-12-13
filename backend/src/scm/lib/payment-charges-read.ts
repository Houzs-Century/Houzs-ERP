import type { Variables } from '../env';
import { paginateAll } from './paginate-all';
import { chargeSharesOf } from '../../acc/settlement-sold-by';

const CHUNK = 150;

/** A merchant-report line, with the lead of the lines it was matched together with (null = its own lead). */
export type ChargeLine = { id: number; leadId: number | null; acquirer: string | null; grossSen: number; feeSen: number; statementShareSen: number };
export type ChargeMatch = { rowId: number; paymentId: string; amountSen: number };

/** What each matched payment's card money cost, in sen, and the acquirer that carried it. */
export function paymentCharges(lines: readonly ChargeLine[], matches: readonly ChargeMatch[]): Map<string, { chargeSen: number; acquirer: string | null }> {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const leadOf = (id: number): number => byId.get(id)?.leadId ?? id;
  const groups = new Map<number, { grossSen: number; costSen: number }>();
  for (const l of lines) {
    const g = groups.get(leadOf(l.id)) ?? { grossSen: 0, costSen: 0 };
    g.grossSen += l.grossSen;
    g.costSen += l.feeSen + l.statementShareSen;
    groups.set(leadOf(l.id), g);
  }
  const exact = new Map<string, { sen: number; acquirer: string | null }>();
  for (const m of matches) {
    const lead = leadOf(m.rowId);
    const g = groups.get(lead);
    const part = g && g.grossSen > 0 ? (g.costSen * m.amountSen) / g.grossSen : 0;
    const at = exact.get(m.paymentId) ?? { sen: 0, acquirer: byId.get(lead)?.acquirer ?? byId.get(m.rowId)?.acquirer ?? null };
    at.sen += part;
    exact.set(m.paymentId, at);
  }
  return new Map([...exact].map(([id, v]) => [id, { chargeSen: Math.round(v.sen), acquirer: v.acquirer }]));
}

type MatchRow = { settlement_row_id: number; payment_id: string; amount_sen: number | null };
type LineRow = { id: number; batch_id: number | null; acquirer_code: string | null; gross_sen: number | null; fee_sen: number | null; matched_with_row_id: number | null };

const chunks = <T,>(list: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
};

export type PaymentChargesRead =
  | { ok: true; charges: Map<string, { chargeSen: number; acquirer: string | null }> }
  | { ok: false; what: string; error: unknown };

/**
 * What each order payment's card money cost, read from Merchant Recon: the
 * merchant-report lines the payments were matched with, the lines matched
 * together with those, and the reports' statement charges, priced by
 * `paymentCharges`. A payment no line was matched with is not in the map.
 */
export async function readPaymentCharges(
  sb: Variables['supabase'], companyId: number, paymentIds: readonly string[],
): Promise<PaymentChargesRead> {
  const fail = (what: string, error: unknown): PaymentChargesRead => ({ ok: false, what, error });

  const matches: ChargeMatch[] = [];
  for (const ids of chunks(paymentIds)) {
    const res = await paginateAll<MatchRow>((f, t) =>
      sb.from('acc_settlement_matches').select('settlement_row_id, payment_id, amount_sen')
        .eq('company_id', companyId).eq('payment_source', 'SOPAY').in('payment_id', ids)
        .order('id').range(f, t));
    if (res.error) return fail('card matches', res.error);
    for (const m of (res.data ?? []) as MatchRow[]) {
      matches.push({ rowId: Number(m.settlement_row_id), paymentId: String(m.payment_id), amountSen: Number(m.amount_sen ?? 0) });
    }
  }

  const lineRows = new Map<number, LineRow>();
  const readLines = async (column: 'id' | 'matched_with_row_id', ids: number[]): Promise<unknown> => {
    for (const part of chunks(ids)) {
      const res = await paginateAll<LineRow>((f, t) =>
        sb.from('acc_settlement_rows').select('id, batch_id, acquirer_code, gross_sen, fee_sen, matched_with_row_id')
          .eq('company_id', companyId).in(column, part).order('id').range(f, t));
      if (res.error) return res.error;
      for (const r of (res.data ?? []) as LineRow[]) lineRows.set(Number(r.id), r);
    }
    return null;
  };
  const matchedErr = await readLines('id', [...new Set(matches.map((m) => m.rowId))]);
  if (matchedErr) return fail('card lines', matchedErr);
  const leads = [...new Set([...lineRows.values()].map((r) => Number(r.matched_with_row_id ?? r.id)))];
  const leadErr = await readLines('id', leads.filter((id) => !lineRows.has(id)));
  if (leadErr) return fail('card lines', leadErr);
  const memberErr = await readLines('matched_with_row_id', leads);
  if (memberErr) return fail('card lines', memberErr);

  const adjustmentOf = new Map<number, number>();
  for (const ids of chunks([...new Set([...lineRows.values()].map((r) => r.batch_id).filter((x): x is number => x != null))])) {
    const { data, error } = await sb.from('acc_settlement_batches').select('id, adjustment_sen').eq('company_id', companyId).in('id', ids);
    if (error) return fail('merchant reports', error);
    for (const b of (Array.isArray(data) ? data : []) as Array<{ id: number; adjustment_sen: number | null }>) {
      if (Number(b.adjustment_sen ?? 0) !== 0) adjustmentOf.set(Number(b.id), Number(b.adjustment_sen));
    }
  }
  const shareOf = new Map<number, number>();
  for (const ids of chunks([...adjustmentOf.keys()])) {
    const siblings = await paginateAll<{ id: number; batch_id: number; gross_sen: number | null }>((f, t) =>
      sb.from('acc_settlement_rows').select('id, batch_id, gross_sen')
        .eq('company_id', companyId).in('batch_id', ids).order('id').range(f, t));
    if (siblings.error) return fail('merchant report lines', siblings.error);
    const byBatch = new Map<number, Array<{ id: number; grossSen: number }>>();
    for (const r of (siblings.data ?? []) as Array<{ id: number; batch_id: number; gross_sen: number | null }>) {
      const list = byBatch.get(Number(r.batch_id)) ?? [];
      list.push({ id: Number(r.id), grossSen: Number(r.gross_sen ?? 0) });
      byBatch.set(Number(r.batch_id), list);
    }
    for (const [batchId, list] of byBatch) {
      for (const [rowId, sen] of chargeSharesOf(adjustmentOf.get(batchId) ?? 0, list)) shareOf.set(rowId, sen);
    }
  }

  const lines: ChargeLine[] = [...lineRows.values()].map((r) => ({
    id: Number(r.id), leadId: r.matched_with_row_id == null ? null : Number(r.matched_with_row_id), acquirer: r.acquirer_code,
    grossSen: Number(r.gross_sen ?? 0), feeSen: Number(r.fee_sen ?? 0), statementShareSen: shareOf.get(Number(r.id)) ?? 0,
  }));
  return { ok: true, charges: paymentCharges(lines, matches) };
}
