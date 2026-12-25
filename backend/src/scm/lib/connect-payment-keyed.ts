/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */

/** A payment already in the ERP that may be the one being pushed. */
export type KeyedPayment = {
  id: string;
  so_doc_no: string;
  amount_sen: number;
  paid_at: string | null;
  approval_code: string | null;
  note: string | null;
  standsForAnEarlierPush: boolean;
};

export type PushedPayment = {
  connectPaymentId: string;
  docNo: string;
  amountSen: number;
  paidAt: string;
  codes: Array<string | null | undefined>;
};

export type KeyedVerdict = { kind: 'new' } | { kind: 'same'; id: string } | { kind: 'maybe'; row: KeyedPayment };

const SHORTEST_CODE = 5;
const SAME_CODE_DAYS = 10;
const SAME_AMOUNT_DAYS = 3;

const bareCode = (v: string | null | undefined): string => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const provingCodes = (codes: Array<string | null | undefined>): string[] =>
  codes.map(bareCode).filter((c) => c.length >= SHORTEST_CODE && /\d/.test(c));

const sameCodeOrItsTail = (a: string, b: string): boolean => (a.length <= b.length ? b.endsWith(a) : a.endsWith(b));

const daysApart = (a: string, b: string): number =>
  Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 86_400_000;

const referenceInNote = (note: string | null): string | null => /; ref ([^;)]+)/.exec(note ?? '')?.[1] ?? null;

const bookedByPush = (note: string | null, connectPaymentId: string): boolean =>
  /\(connect_payment_id=([^;)]+)/.exec(note ?? '')?.[1] === connectPaymentId;

/**
 * Is this money already in the ERP? Staff key slips in by hand too, one slip can pay several orders, and the same
 * slip can be confirmed twice in Connect.
 * - Only a hand-keyed payment of the same amount and reference on the same order is taken as this payment.
 * - The same reference on anything else, or the same amount keyed by hand on nearly the same day, may be it: a
 *   person looks. Nothing that only may be the same is ever dropped or booked.
 */
export function alreadyKeyed(rows: KeyedPayment[], push: PushedPayment): KeyedVerdict {
  const own = rows.find((r) => bookedByPush(r.note, push.connectPaymentId));
  if (own) return { kind: 'same', id: own.id };

  const codes = provingCodes(push.codes);
  const near = rows
    .filter((r): r is KeyedPayment & { paid_at: string } => Boolean(r.paid_at))
    .map((row) => ({ row, days: daysApart(row.paid_at, push.paidAt) }))
    .filter((r) => r.days <= SAME_CODE_DAYS)
    .sort((a, b) => a.days - b.days);
  const samePlace = (r: KeyedPayment) => r.so_doc_no === push.docNo && r.amount_sen === push.amountSen;
  const sameCode = near.filter(({ row }) =>
    provingCodes([row.approval_code, referenceInNote(row.note)]).some((k) => codes.some((c) => sameCodeOrItsTail(c, k))));

  const same = sameCode.find(({ row }) => samePlace(row) && !row.standsForAnEarlierPush);
  if (same) return { kind: 'same', id: same.row.id };
  const maybe = sameCode[0]
    ?? near.find(({ row, days }) => samePlace(row) && !row.standsForAnEarlierPush && (days <= SAME_AMOUNT_DAYS || !bareCode(row.approval_code)));
  return maybe ? { kind: 'maybe', row: maybe.row } : { kind: 'new' };
}

const COLUMNS = 'id, so_doc_no, amount_sen, paid_at, approval_code, note';

/** Reads the order's payments, and the company's payments that carry the same reference, and judges them. */
export async function findKeyedPayment(
  sb: any,
  push: PushedPayment & { companyId: number },
): Promise<{ ok: true; verdict: KeyedVerdict } | { ok: false; error: string }> {
  const payments = () => sb.from('mfg_sales_order_payments').select(COLUMNS).eq('company_id', push.companyId);
  const tails = [...new Set(provingCodes(push.codes).map((c) => c.slice(-SHORTEST_CODE)))];
  const [pushed, ...reads] = await Promise.all([
    sb.from('connect_payment_pushes').select('erp_payment_id')
      .eq('company_id', push.companyId).eq('so_doc_no', push.docNo).eq('status', 'recorded'),
    payments().eq('so_doc_no', push.docNo),
    ...tails.flatMap((t) => [payments().ilike('approval_code', `%${t}`), payments().ilike('note', `%; ref %${t}%`)]),
  ]);
  const error = pushed.error ?? reads.find((r: { error: unknown }) => r.error)?.error;
  if (error) return { ok: false, error: error.message };
  const recognised = new Set((pushed.data as { erp_payment_id: string | null }[]).map((r) => String(r.erp_payment_id)));
  const rows = new Map<string, KeyedPayment>();
  for (const r of reads.flatMap((read: { data: Omit<KeyedPayment, 'standsForAnEarlierPush'>[] }) => read.data)) {
    rows.set(String(r.id), { ...r, standsForAnEarlierPush: recognised.has(String(r.id)) || /connect_payment_id=/.test(r.note ?? '') });
  }
  return { ok: true, verdict: alreadyKeyed([...rows.values()], push) };
}
