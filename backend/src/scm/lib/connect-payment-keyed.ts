/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */

/** A payment already on the order with the amount being pushed. */
export type KeyedPayment = { id: string; paid_at: string | null; approval_code: string | null; fromConnect: boolean };

export type KeyedVerdict = { kind: 'new' } | { kind: 'same'; id: string } | { kind: 'maybe'; paidAt: string };

const bareCode = (v: string | null | undefined): string => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const sameCodeOrItsTail = (a: string, b: string): boolean => {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 5 && long.endsWith(short);
};

const daysApart = (a: string, b: string): number =>
  Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 86_400_000;

/**
 * Is this money already on the order (staff key slips in by hand too)? `rows` are the order's payments of exactly
 * this amount. The same reference, or the last 5+ characters of it, within 10 days is the same payment. A
 * hand-keyed one within 3 days with another reference may be it: a person looks.
 * Payments that came from Connect with other references are other payments.
 */
export function alreadyKeyed(
  rows: KeyedPayment[],
  push: { paidAt: string; codes: Array<string | null | undefined> },
): KeyedVerdict {
  const codes = push.codes.map(bareCode).filter(Boolean);
  const near = rows
    .filter((r): r is KeyedPayment & { paid_at: string } => Boolean(r.paid_at))
    .map((r) => ({ ...r, days: daysApart(r.paid_at, push.paidAt) }))
    .sort((a, b) => a.days - b.days);
  const same = near.find((r) => r.days <= 10 && codes.some((c) => sameCodeOrItsTail(c, bareCode(r.approval_code))));
  if (same) return { kind: 'same', id: same.id };
  const maybe = near.find((r) => !r.fromConnect && r.days <= 3);
  return maybe ? { kind: 'maybe', paidAt: maybe.paid_at.slice(0, 10) } : { kind: 'new' };
}

/** Reads the order's payments of this amount and judges them. */
export async function findKeyedPayment(
  sb: any,
  push: { companyId: number; docNo: string; amountSen: number; paidAt: string; codes: Array<string | null | undefined> },
): Promise<{ ok: true; verdict: KeyedVerdict } | { ok: false; error: string }> {
  const [rows, pushed] = await Promise.all([
    sb.from('mfg_sales_order_payments').select('id, paid_at, approval_code')
      .eq('company_id', push.companyId).eq('so_doc_no', push.docNo).eq('amount_sen', push.amountSen),
    sb.from('connect_payment_pushes').select('erp_payment_id')
      .eq('company_id', push.companyId).eq('so_doc_no', push.docNo).eq('status', 'recorded'),
  ]);
  const error = rows.error ?? pushed.error;
  if (error) return { ok: false, error: error.message };
  const ours = new Set((pushed.data as { erp_payment_id: string | null }[]).map((r) => String(r.erp_payment_id)));
  const keyed = (rows.data as Omit<KeyedPayment, 'fromConnect'>[]).map((r) => ({ ...r, fromConnect: ours.has(String(r.id)) }));
  return { ok: true, verdict: alreadyKeyed(keyed, push) };
}
