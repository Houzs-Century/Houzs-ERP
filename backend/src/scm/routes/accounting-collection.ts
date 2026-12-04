/* The Collection report (owner 2026-09-12): per salesman, two views —
   DEPOSIT: of the orders opened in the period (by SO date), how much deposit
   came in against the order value, and which orders sit under the threshold
   (他 50% 以下的我也需要知道); BALANCE: of those orders already delivered, how
   much of the balance after deposit has come in. "Collected" is read from the
   payments recorded on the order — the SO's own balance columns are not
   maintained. Deposit or balance is the Cash Flow's rule (acc/order-payment-kind;
   owner 2026-12-04, Collection follows the Cash Flow), read over every payment
   on the order whatever its date: the payment that pays the order up on a later
   day than its first payment is balance, every other one deposit. The deposit
   mark on a payment is not read — only the payments keyed with the order carry
   it, so money paid later counted as balance however little of the order it
   covered. Each salesman's deposit is also split by the method it came in by,
   with what the card money cost (owner 2026-12-04: 点开 sales person 看到他们用
   什么方式收钱，然后点开那个方式才看到订单; 也要能看到 charges), built in
   scm/lib/collection-deposit-methods. GET /accounting/reports/collection; see
   accounting.md (docs/bugs/0825). */

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { paginateAll } from '../lib/paginate-all';
import { absorbsOrderDeposit } from '../lib/si-order-deposit';
import { paymentKinds } from '../../acc/order-payment-kind';
import { SO_DELIVERED_OR_BEYOND, SO_NOT_AN_ORDER } from '../shared/so-deliverable-states';
import { readPaymentCharges } from '../lib/payment-charges-read';
import {
  depositCharges, depositMethods, depositPieces, methodNames,
  type DepositMethodRow, type DepositPaymentFact, type DepositPiece, type MethodOption,
} from '../lib/collection-deposit-methods';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
const requirePerm = (c: Ctx): boolean => hasHouzsPerm(c, 'scm.payment_voucher.post');
const NO_PERM = { error: "You don't have permission to read the financial statements." };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const NOT_AN_ORDER = SO_NOT_AN_ORDER;
/** Delivered or beyond: the balance stage by STATUS. An order with a live
    sales invoice is at the balance stage whatever its status says, and its
    balance is measured against what was BILLED — the invoice's total — not
    the order's (docs/bugs/0831: the owner's "balance paid / convert to sales
    invoice"). Until every delivery raises its invoice, the status keeps the
    delivered-but-uninvoiced orders in view. The set is the sales side's one
    reading (scm/shared/so-deliverable-states), shared with the final-invoice
    backlog. */
const DELIVERED = SO_DELIVERED_OR_BEYOND;
type SiRow = { so_doc_no: string | null; invoice_number: string; status: string | null; total_sen: number | null };

type SoRow = {
  doc_no: string; so_date: string; status: string; debtor_name: string | null;
  local_total_sen: number | null; salesperson_id: string | null; agent: string | null;
};
type PayRow = {
  id: string | number; so_doc_no: string; amount_sen: number | null; paid_at: string | null; created_at: string | null;
  method: string | null; merchant_provider: string | null; installment_months: number | null; online_type: string | null;
};

export type CollectionOrder = {
  docNo: string; soDate: string; status: string; customer: string | null;
  totalSen: number; depositSen: number; balancePaidSen: number; collectedSen: number; outstandingSen: number;
  depositPct: number; balanceDueSen: number; balancePct: number; delivered: boolean; belowThreshold: boolean;
  invoiceNumber: string | null; billedSen: number;
};
export type CollectionRow = {
  salespersonId: string | null; salesperson: string;
  orders: number; totalSen: number; depositSen: number; depositPct: number; belowCount: number;
  delivered: { orders: number; totalSen: number; billedSen: number; depositSen: number; balanceDueSen: number; balancePaidSen: number; balancePct: number; outstandingSen: number };
  chargeSen: number; chargePct: number; notMatched: number; notMatchedSen: number;
  methods: DepositMethodRow[];
  sos: CollectionOrder[];
};

const pct = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
const sum = <T,>(rows: readonly T[], pick: (r: T) => number): number => rows.reduce((s, r) => s + pick(r), 0);

export const collectionReport = async (c: Ctx): Promise<Response> => {
  if (!requirePerm(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const from = String(c.req.query('from') ?? '').trim();
  const to = String(c.req.query('to') ?? '').trim();
  if (!DATE.test(from) || !DATE.test(to) || from > to) {
    return c.json({ error: 'bad_range', message: 'from and to must be YYYY-MM-DD, from on or before to.' }, 400);
  }
  const thresholdRaw = Number(c.req.query('threshold') ?? 50);
  const thresholdPct = Number.isFinite(thresholdRaw) && thresholdRaw > 0 && thresholdRaw <= 100 ? thresholdRaw : 50;
  const onlySalesperson = String(c.req.query('salesperson') ?? '').trim() || null;
  const sb = c.get('supabase');
  const companyId = co.companyId;

  const sos = await paginateAll<SoRow>((f, t) =>
    sb.from('mfg_sales_orders')
      .select('doc_no, so_date, status, debtor_name, local_total_sen, salesperson_id, agent')
      .eq('company_id', companyId).gte('so_date', from).lte('so_date', to)
      .order('so_date').order('doc_no').range(f, t));
  if (sos.error) return c.json({ error: 'load_failed', reason: String((sos.error as { message?: string }).message ?? sos.error) }, 500);
  const orders = ((sos.data ?? []) as SoRow[])
    .filter((s) => !NOT_AN_ORDER.has(String(s.status)))
    .filter((s) => onlySalesperson == null || String(s.salesperson_id ?? '') === onlySalesperson);

  const docs = orders.map((s) => s.doc_no);
  const payRows: PayRow[] = [];
  for (let i = 0; i < docs.length; i += 150) {
    const chunk = docs.slice(i, i + 150);
    const pays = await paginateAll<PayRow>((f, t) =>
      sb.from('mfg_sales_order_payments')
        .select('id, so_doc_no, amount_sen, paid_at, created_at, method, merchant_provider, installment_months, online_type')
        .eq('company_id', companyId).in('so_doc_no', chunk)
        .order('id').range(f, t));
    if (pays.error) return c.json({ error: 'load_failed', reason: String((pays.error as { message?: string }).message ?? pays.error) }, 500);
    for (const p of (pays.data ?? []) as PayRow[]) payRows.push(p);
  }
  const kindOf = paymentKinds({
    orders: orders.map((s) => ({ doc_no: s.doc_no, local_total_sen: s.local_total_sen })),
    payments: payRows.map((p) => ({ id: String(p.id), so_doc_no: p.so_doc_no, amount_sen: Number(p.amount_sen ?? 0), paid_at: p.paid_at, created_at: p.created_at })),
  });
  const paid = new Map<string, { deposit: number; balance: number }>();
  for (const p of payRows) {
    const at = paid.get(p.so_doc_no) ?? { deposit: 0, balance: 0 };
    if (kindOf.get(String(p.id)) === 'BAL') at.balance += Number(p.amount_sen ?? 0); else at.deposit += Number(p.amount_sen ?? 0);
    paid.set(p.so_doc_no, at);
  }

  const depositFacts: DepositPaymentFact[] = payRows.filter((p) => kindOf.get(String(p.id)) !== 'BAL').map((p) => ({
    id: String(p.id), docNo: p.so_doc_no, amountSen: Number(p.amount_sen ?? 0), method: String(p.method ?? ''),
    provider: p.merchant_provider, months: p.installment_months, onlineType: p.online_type,
  }));
  const charged = await readPaymentCharges(sb, companyId, depositFacts.map((p) => p.id));
  if (!charged.ok) {
    return c.json({ error: 'load_failed', reason: `${charged.what}: ${String((charged.error as { message?: string } | null)?.message ?? charged.error)}` }, 500);
  }
  const { data: methodRows, error: methodErr } = await sb.from('so_dropdown_options')
    .select('value, label, sort_order').eq('company_id', companyId).eq('category', 'payment_method');
  if (methodErr) return c.json({ error: 'load_failed', reason: methodErr.message }, 500);
  const names = methodNames((Array.isArray(methodRows) ? methodRows : []) as MethodOption[]);
  const piecesOf = new Map<string, DepositPiece[]>();
  for (const piece of depositPieces(depositFacts, charged.charges, names.labelOf)) {
    const list = piecesOf.get(piece.docNo) ?? [];
    list.push(piece);
    piecesOf.set(piece.docNo, list);
  }

  const invoiceOf = new Map<string, { number: string; totalSen: number }>();
  for (let i = 0; i < docs.length; i += 150) {
    const chunk = docs.slice(i, i + 150);
    const sis = await paginateAll<SiRow>((f, t) =>
      sb.from('sales_invoices')
        .select('so_doc_no, invoice_number, status, total_sen')
        .eq('company_id', companyId).in('so_doc_no', chunk)
        .order('invoice_number').range(f, t));
    if (sis.error) return c.json({ error: 'load_failed', reason: String((sis.error as { message?: string }).message ?? sis.error) }, 500);
    for (const inv of (sis.data ?? []) as SiRow[]) {
      if (!inv.so_doc_no || !absorbsOrderDeposit(inv.status)) continue;
      const at = invoiceOf.get(inv.so_doc_no);
      invoiceOf.set(inv.so_doc_no, at
        ? { number: at.number, totalSen: at.totalSen + Number(inv.total_sen ?? 0) }
        : { number: String(inv.invoice_number), totalSen: Number(inv.total_sen ?? 0) });
    }
  }

  const staffIds = [...new Set(orders.map((s) => s.salesperson_id).filter((x): x is string => typeof x === 'string' && x !== ''))];
  const nameOf = new Map<string, string>();
  for (let i = 0; i < staffIds.length; i += 150) {
    const chunk = staffIds.slice(i, i + 150);
    const { data: staff, error: stErr } = await sb.from('staff').select('id, name').in('id', chunk);
    if (stErr) return c.json({ error: 'load_failed', reason: stErr.message }, 500);
    for (const s of (Array.isArray(staff) ? staff : []) as Array<{ id: string; name: string | null }>) nameOf.set(String(s.id), String(s.name ?? s.id));
  }

  const perOrder: CollectionOrder[] = orders.map((s) => {
    const p = paid.get(s.doc_no) ?? { deposit: 0, balance: 0 };
    const totalSen = Number(s.local_total_sen ?? 0);
    const inv = invoiceOf.get(s.doc_no) ?? null;
    const billedSen = inv ? inv.totalSen : totalSen;
    const collectedSen = p.deposit + p.balance;
    const balanceDueSen = Math.max(billedSen - p.deposit, 0);
    return {
      docNo: s.doc_no, soDate: String(s.so_date).slice(0, 10), status: String(s.status), customer: s.debtor_name ?? null,
      totalSen, depositSen: p.deposit, balancePaidSen: p.balance, collectedSen, outstandingSen: billedSen - collectedSen,
      depositPct: pct(p.deposit, totalSen), balanceDueSen, balancePct: pct(p.balance, balanceDueSen),
      delivered: inv != null || DELIVERED.has(String(s.status)), belowThreshold: totalSen > 0 && pct(p.deposit, totalSen) < thresholdPct,
      invoiceNumber: inv?.number ?? null, billedSen,
    };
  });

  const bySeller = new Map<string, { id: string | null; name: string; sos: CollectionOrder[] }>();
  orders.forEach((s, i) => {
    const id = s.salesperson_id ? String(s.salesperson_id) : null;
    const name = id ? (nameOf.get(id) ?? (s.agent ?? id)) : (s.agent ?? 'Unassigned');
    const key = id ?? `agent:${name}`;
    const at = bySeller.get(key) ?? { id, name, sos: [] };
    at.sos.push(perOrder[i]!);
    bySeller.set(key, at);
  });

  const rowOf = (id: string | null, name: string, sos: CollectionOrder[]): CollectionRow => {
    const dl = sos.filter((o) => o.delivered);
    const totalSen = sum(sos, (o) => o.totalSen);
    const depositSen = sum(sos, (o) => o.depositSen);
    const dlDue = sum(dl, (o) => o.balanceDueSen);
    const dlPaid = sum(dl, (o) => o.balancePaidSen);
    return {
      salespersonId: id, salesperson: name,
      orders: sos.length, totalSen, depositSen, depositPct: pct(depositSen, totalSen), belowCount: sos.filter((o) => o.belowThreshold).length,
      delivered: {
        orders: dl.length, totalSen: sum(dl, (o) => o.totalSen), billedSen: sum(dl, (o) => o.billedSen), depositSen: sum(dl, (o) => o.depositSen),
        balanceDueSen: dlDue, balancePaidSen: dlPaid, balancePct: pct(dlPaid, dlDue), outstandingSen: sum(dl, (o) => o.outstandingSen),
      },
      ...depositCharges(sos, piecesOf, depositSen),
      methods: depositMethods(sos, piecesOf, names),
      sos,
    };
  };
  const rows = [...bySeller.values()]
    .map((g) => rowOf(g.id, g.name, g.sos))
    .sort((a, b) => b.totalSen - a.totalSen || a.salesperson.localeCompare(b.salesperson));
  const totals = rowOf(null, 'Total', perOrder);
  return c.json({ from, to, thresholdPct, rows, totals: { ...totals, methods: [], sos: [] } });
};
