// ----------------------------------------------------------------------------
// money-at-company-keys — the customer payments whose money another company
// holds (owner 2026-11-30; scm.acc_money_at_company, written by
// acc/money-at-company).
//
// Such a payment is SETTLED here, as one a confirmed report line or a bank
// movement holds: it leaves Payments not matched yet and Merchant Recon's lists
// and pools, the receipt-rebank tool leaves it where it is, and it may not be
// edited until it is put back. These are the reads every one of those asks; a
// module of its own so that the readers do not import the writer.
//
// Every read fails closed: "could not tell" is never "not held".
// ----------------------------------------------------------------------------

import { chunkIn, paginateAll } from '../scm/lib/paginate-all';

export const MONEY_AT_TABLE = 'acc_money_at_company';

type Sb = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- PostgREST builders are chained structurally, as in paginate-all
type Fail = { ok: false; reason: string };

export type MoneyAtRow = {
  id: number;
  other_company_id: number;
  payment_source: 'SOPAY' | 'SIPAY';
  payment_id: string;
  doc_no: string | null;
  kind: 'transfer' | 'card';
  gross_sen: number;
  charge_sen: number;
  from_account_code: string;
  link_account_code: string;
  other_line_id: number | null;
  je_no: string | null;
  created_by: string | null;
  created_at: string;
};

export const MONEY_AT_COLUMNS = 'id, other_company_id, payment_source, payment_id, doc_no, kind, gross_sen, charge_sen,'
  + ' from_account_code, link_account_code, other_line_id, je_no, created_by, created_at';

export const moneyAtKey = (source: string, id: string): string => `${source}:${id}`;

/** Every row of these payments — or of the whole company when `payments` is null — by `${source}:${id}`. */
export async function loadMoneyAtRows(
  sb: Sb, companyId: number, payments: ReadonlyArray<{ source: string; id: string }> | null,
): Promise<{ ok: true; rows: Map<string, MoneyAtRow> } | Fail> {
  const rows = new Map<string, MoneyAtRow>();
  const keep = (list: unknown[]) => {
    for (const r of list as MoneyAtRow[]) rows.set(moneyAtKey(String(r.payment_source), String(r.payment_id)), r);
  };
  if (payments === null) {
    const all = await paginateAll<MoneyAtRow>((f, t) => sb.from(MONEY_AT_TABLE).select(MONEY_AT_COLUMNS)
      .eq('company_id', companyId).order('id').range(f, t));
    if (all.error) return { ok: false, reason: `money another company holds: ${all.error.message}` };
    keep(all.data ?? []);
    return { ok: true, rows };
  }
  const idsBySource = new Map<string, Set<string>>();
  for (const p of payments) {
    const ids = idsBySource.get(p.source) ?? new Set<string>();
    ids.add(String(p.id));
    idsBySource.set(p.source, ids);
  }
  const reads = await Promise.all([...idsBySource].map(([source, ids]) => chunkIn<MoneyAtRow>([...ids], (batch, f, t) => sb
    .from(MONEY_AT_TABLE).select(MONEY_AT_COLUMNS)
    .eq('company_id', companyId).eq('payment_source', source).in('payment_id', batch)
    .order('id').range(f, t))));
  for (const r of reads) {
    if (r.error) return { ok: false, reason: `money another company holds: ${r.error.message}` };
    keep(r.data);
  }
  return { ok: true, rows };
}

/** `${source}:${id}` of each of these payments (or the company's, for null) whose money another company holds. */
export async function loadMoneyAtKeys(
  sb: Sb, companyId: number, payments: ReadonlyArray<{ source: string; id: string }> | null,
): Promise<{ ok: true; keys: Set<string> } | Fail> {
  const got = await loadMoneyAtRows(sb, companyId, payments);
  if (!got.ok) return got;
  return { ok: true, keys: new Set(got.rows.keys()) };
}

/** The row of one payment, or null. */
export async function moneyAtRowOf(
  sb: Sb, companyId: number, source: string, paymentId: string,
): Promise<{ ok: true; row: MoneyAtRow | null } | Fail> {
  const { data, error } = await sb.from(MONEY_AT_TABLE).select(MONEY_AT_COLUMNS)
    .eq('company_id', companyId).eq('payment_source', source).eq('payment_id', paymentId).maybeSingle();
  if (error) return { ok: false, reason: `money another company holds: ${String(error.message ?? error)}` };
  return { ok: true, row: (data as MoneyAtRow | null) ?? null };
}
