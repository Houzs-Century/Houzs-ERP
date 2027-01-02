import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId, scopeToCompany } from '../lib/companyScope';
import { paginateAll } from '../lib/paginate-all';
import { normalizeVendor } from '../../acc/bill-extract';
import { suggestLineAccounts, type PastLine } from '../../acc/line-account-memory';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type LineRow = { line_no: number; description: string | null; debit_account_code: string | null };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LINES = 100;
const MAX_TEXT = 300;
const RECENT_BILLS_PER_KIND = 60;
const NAME_PROBE_ROWS = 500;
const NOT_BILL_PURPOSES = '(SUPPLIER_PAYMENT,CUSTOMER_REFUND)';

const longestWord = (key: string): string => key.split(' ').reduce((a, b) => (b.length > a.length ? b : a), '');

/**
 * POST /payment-vouchers/line-accounts — the account each line of a read bill
 * starts with, learned from the same vendor's saved AP invoices and plain
 * vouchers (acc/line-account-memory.ts says how). The forms ask when a read
 * fills the lines and again when the supplier or payee is picked, because the
 * reader often cannot name the supplier itself. Reads only.
 *
 * Body `{ supplierId: string | null, payeeName: string | null, descriptions:
 * Array<string | null> }` → `{ accounts: Array<string | null> }`; the payee
 * name wins over the supplier when both are sent. The vendor key's longest
 * word narrows the reads (a word of a normalized name is a plain substring of
 * the stored name) and the exact key decides. AP payments (their line debits
 * the AP control) and refunds say nothing about what a vendor's bills are for,
 * and an account closed since the bill was saved is never offered.
 */
export const lineAccountsHandler = async (c: Ctx) => {
  if (!hasHouzsPerm(c, 'scm.payment_voucher.create') && !hasHouzsPerm(c, 'scm.payment_voucher.write')) {
    return c.json({ error: "You don't have permission to do that." }, 403);
  }
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let raw: unknown;
  try { raw = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const body = (raw ?? {}) as { supplierId?: unknown; payeeName?: unknown; descriptions?: unknown };
  if (!Array.isArray(body.descriptions) || body.descriptions.length > MAX_LINES) {
    return c.json({ error: 'invalid_lines', message: `Send up to ${MAX_LINES} line descriptions.` }, 400);
  }
  const descriptions = (body.descriptions as unknown[]).map((d) => (typeof d === 'string' ? d.slice(0, MAX_TEXT) : null));
  const nothing = () => c.json({ accounts: descriptions.map(() => null) });
  const loadFailed = (e: { message: string }) => c.json({ error: 'load_failed', reason: e.message }, 500);
  const sb = c.get('supabase');

  let vendorName = typeof body.payeeName === 'string' ? body.payeeName.trim() : '';
  if (!vendorName && typeof body.supplierId === 'string' && UUID_RE.test(body.supplierId)) {
    const { data: sup, error } = await scopeToCompany(sb.from('suppliers').select('name').eq('id', body.supplierId), c).maybeSingle();
    if (error) return loadFailed(error);
    vendorName = String(sup?.name ?? '');
  }
  const key = normalizeVendor(vendorName);
  if (!key) return nothing();
  const namePattern = `%${longestWord(key)}%`;

  const [supRes, pvRes, memRes] = await Promise.all([
    scopeToCompany(sb.from('suppliers').select('id, name').ilike('name', namePattern), c),
    scopeToCompany(sb.from('payment_vouchers').select('id, payee_name, created_at')
      .ilike('payee_name', namePattern)
      .neq('status', 'CANCELLED')
      .not('purpose', 'in', NOT_BILL_PURPOSES)
      .order('created_at', { ascending: false })
      .limit(NAME_PROBE_ROWS), c),
    scopeToCompany(sb.from('acc_vendor_memory').select('debit_account_code').eq('vendor_key', key), c).maybeSingle(),
  ]);
  const headErr = supRes.error ?? pvRes.error ?? memRes.error;
  if (headErr) return loadFailed(headErr);

  const supplierIds = ((supRes.data ?? []) as Array<{ id: string; name: string | null }>)
    .filter((s) => normalizeVendor(s.name ?? '') === key).map((s) => s.id);
  const pvHeads = ((pvRes.data ?? []) as Array<{ id: string; payee_name: string | null; created_at: string }>)
    .filter((p) => normalizeVendor(p.payee_name ?? '') === key).slice(0, RECENT_BILLS_PER_KIND);
  let apHeads: Array<{ id: string; created_at: string }> = [];
  if (supplierIds.length > 0) {
    const { data, error } = await scopeToCompany(sb.from('ap_invoices').select('id, created_at')
      .in('supplier_id', supplierIds)
      .neq('status', 'CANCELLED')
      .eq('opening', false)
      .order('created_at', { ascending: false })
      .limit(RECENT_BILLS_PER_KIND), c);
    if (error) return loadFailed(error);
    apHeads = data as Array<{ id: string; created_at: string }>;
  }

  const apIds = apHeads.map((h) => h.id);
  const pvIds = pvHeads.map((h) => h.id);
  const [apLines, pvLines] = await Promise.all([
    apIds.length === 0 ? { data: [], error: null } : paginateAll<LineRow & { invoice_id: string }>((from, to) => scopeToCompany(
      sb.from('ap_invoice_lines').select('invoice_id, line_no, description, debit_account_code')
        .in('invoice_id', apIds).order('invoice_id').order('line_no').order('id').range(from, to), c)),
    pvIds.length === 0 ? { data: [], error: null } : paginateAll<LineRow & { pv_id: string }>((from, to) => scopeToCompany(
      sb.from('payment_voucher_lines').select('pv_id, line_no, description, debit_account_code')
        .in('pv_id', pvIds).order('pv_id').order('line_no').order('id').range(from, to), c)),
  ]);
  const lineErr = apLines.error ?? pvLines.error;
  if (lineErr) return loadFailed(lineErr);

  const savedAt = new Map<string, string>([...apHeads, ...pvHeads].map((h) => [h.id, h.created_at]));
  const saved = [
    ...(apLines.data ?? []).map((l) => ({ ...l, parent: l.invoice_id })),
    ...(pvLines.data ?? []).map((l) => ({ ...l, parent: l.pv_id })),
  ].filter((l): l is typeof l & { debit_account_code: string } => !!l.debit_account_code);
  saved.sort((a, b) => {
    const ta = savedAt.get(a.parent) ?? '';
    const tb = savedAt.get(b.parent) ?? '';
    if (ta !== tb) return ta < tb ? 1 : -1;
    if (a.parent !== b.parent) return a.parent < b.parent ? -1 : 1;
    return a.line_no - b.line_no;
  });

  const remembered = ((memRes.data as { debit_account_code: string | null } | null)?.debit_account_code) ?? null;
  const codes = [...new Set([...saved.map((l) => l.debit_account_code), ...(remembered ? [remembered] : [])])];
  if (codes.length === 0) return nothing();
  const { data: openRows, error: accErr } = await scopeToCompany(
    sb.from('accounts').select('account_code').in('account_code', codes).eq('is_active', true), c,
  );
  if (accErr) return loadFailed(accErr);
  const openAccounts = new Set((openRows as Array<{ account_code: string }>).map((a) => a.account_code));
  const past: PastLine[] = saved
    .filter((l) => openAccounts.has(l.debit_account_code))
    .map((l) => ({ description: l.description, account: l.debit_account_code }));
  return c.json({
    accounts: suggestLineAccounts(descriptions, past, remembered !== null && openAccounts.has(remembered) ? remembered : null),
  });
};
