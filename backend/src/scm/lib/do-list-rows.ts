
import { eager } from './concurrency';
import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { canViewScmFinance } from './houzs-perms';
import { resolveDoHeaderSources } from './source-po-trace';
import { resolveDoSourceChains, chainPos } from './do-line-source';
import { listMrpResult, resolveListMrp, type ListMrp, type ListMrpMeta } from './list-mrp-source';
import { activeCompanyId } from './companyScope';
import type { ChainDoLine, SourceChain } from './stock-source-chain';
import { doLifecycleFrom, type DoLifecycle, type DoLifecycleDr, type DoLifecycleSi } from './do-lifecycle';
import { toFollowInvoicesOf, type FollowedOn } from './gifts-to-follow';
import { chunkIn, type PageResult } from './paginate-all';

const PC_BATCH = /(?:^|-)PC[OR]-/i;

const headerPos = (traced: readonly string[], chains: SourceChain[] | undefined): string[] => {
  const pos = traced.filter((po) => !PC_BATCH.test(po));
  return pos.length > 0 ? pos : chainPos(chains);
};

/** The invoices listing each delivery line's gift to follow, per company read. */
export type FollowedByCompany = ReadonlyMap<number, ReadonlyMap<string, FollowedOn[]>>;

export type DoListRowDeps = {
  financeKeys: readonly string[];
};

export async function soProcessingDates(
  sb: Variables['supabase'],
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const docNos = [...new Set(rows.map((r) => r.so_doc_no as string | null).filter((d): d is string => !!d))];
  if (docNos.length === 0) return out;
  const { data, error } = await sb.from('mfg_sales_orders').select('doc_no, processing_date').in('doc_no', docNos);
  if (error) console.error('[do-list] SO processing dates read failed, the field shows blank:', error.message);
  for (const s of ((data ?? []) as Array<{ doc_no: string | null; processing_date: string | null }>)) {
    if (s.doc_no) out.set(s.doc_no, s.processing_date ?? null);
  }
  return out;
}

export async function buildDoListRows(
  sb: Variables['supabase'],
  c: Context<{ Bindings: Env; Variables: Variables }>,
  rows: Array<{ id: string } & Record<string, unknown>>,
  deps: DoListRowDeps,
  refreshMrp: boolean,
): Promise<{ rows: Array<{ id: string } & Record<string, unknown>>; mrp: ListMrpMeta | null; followed: FollowedByCompany }> {
  const DO_FINANCE_KEYS = deps.financeKeys;
  type ListedLine = ChainDoLine & { si: { doc_no: string | null } | null };
  const listedRead = eager(chunkIn<ListedLine>(rows.map((r) => r.id), (batch, from, to) => sb
      .from('delivery_order_items')
      .select('id, delivery_order_id, item_code, item_group, variants, so_item_id, si:mfg_sales_order_items!so_item_id(doc_no)')
      .in('delivery_order_id', batch).order('id').range(from, to) as unknown as PromiseLike<PageResult<ListedLine>>));
  const processingRead = eager(soProcessingDates(sb, rows));
  const childIds = new Set<string>();
  const invoicedSiByDo = new Map<string, Set<string>>();
  const returnedDrByDo = new Map<string, Set<string>>();
  let lifecycleByDo = new Map<string, DoLifecycle>();
  let lifecycleSis: DoLifecycleSi[] = [];
  let lifecycleDrs: DoLifecycleDr[] = [];
  if (rows.length > 0) {
    const ids = rows.map((r) => r.id);
    const [drRes, siRes] = await Promise.all([
      sb.from('delivery_returns').select('delivery_order_id, return_number, return_date, created_at').in('delivery_order_id', ids).neq('status', 'CANCELLED'),
      sb.from('sales_invoices').select('delivery_order_id, invoice_number, invoice_date, created_at').in('delivery_order_id', ids).neq('status', 'CANCELLED'),
    ]);
    const drRows = (drRes.data ?? []) as Array<DoLifecycleDr & { return_number: string | null }>;
    const siRows = (siRes.data ?? []) as Array<DoLifecycleSi & { invoice_number: string | null }>;
    lifecycleSis = siRows;
    lifecycleDrs = drRows;
    lifecycleByDo = doLifecycleFrom([...new Set(ids.filter(Boolean))], siRows, drRows);
    for (const d of drRows) {
      if (!d.delivery_order_id) continue;
      childIds.add(d.delivery_order_id);
      if (d.return_number) {
        const set = returnedDrByDo.get(d.delivery_order_id) ?? new Set<string>();
        set.add(d.return_number);
        returnedDrByDo.set(d.delivery_order_id, set);
      }
    }
    for (const s of siRows) {
      if (!s.delivery_order_id) continue;
      childIds.add(s.delivery_order_id);
      if (s.invoice_number) {
        const set = invoicedSiByDo.get(s.delivery_order_id) ?? new Set<string>();
        set.add(s.invoice_number);
        invoicedSiByDo.set(s.delivery_order_id, set);
      }
    }
  }
  const sortedNos = (set: Set<string> | undefined): string[] =>
    set ? [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : [];
  const soProcByDoc = (await processingRead)();
  /* Source PO(s) each DO's goods shipped from (owner 2026-07-31): a DO/SI is a
     SALES-side doc, so it shows the durable batch_no = source-PO hard link, not
     an Assigned SO. ONE batched ledger pass across the page (the shared
     resolver — GRN-healed, adjustment-classified).
     2026-08-02 (2990-DO-2607-017): derived as the UNION OF THE DO'S OWN LINES'
     traces (resolveDoHeaderSources), never the raw byDo ledger rollup — the old
     rollup surfaced orphan ledger buckets (re-pointed consumptions / drifted
     variant keys) as phantom chips no item line could explain. Header ≡ ∪(lines)
     by construction now; the orphan buckets stay visible to the read-only check
     (check-so-source-trace.mjs), not to this cell. */
  let sourceTraceByDo = new Map<string, { pos: string[]; adjQty: number }>();
  const sourceSosByDo = new Map<string, Set<string>>();
  const followedByCompany = new Map<number, ReadonlyMap<string, FollowedOn[]>>();
  const chainsByDo = new Map<string, SourceChain[]>();
  const mrpRun: { p: Promise<ListMrp> | null } = { p: null };
  const loadMrp = () => listMrpResult(mrpRun.p ??= resolveListMrp(sb, c, refreshMrp));
  if (rows.length > 0) {
    const lineRead = (await listedRead)();
    if (lineRead.error) throw new Error(`delivery_order_items: ${lineRead.error.message}`);
    const lines = lineRead.data;
    for (const l of lines) {
      if (l.si?.doc_no) sourceSosByDo.set(l.delivery_order_id, (sourceSosByDo.get(l.delivery_order_id) ?? new Set()).add(l.si.doc_no));
    }
    const companyId = activeCompanyId(c) ?? null;
    const headerRead = eager(resolveDoHeaderSources(sb, lines));
    const chainRead = eager(resolveDoSourceChains(sb, companyId, lines, loadMrp));
    sourceTraceByDo = (await headerRead)();
    const companyOf = new Map(rows.map((r) => [r.id, companyId ?? Number(r.company_id)]));
    const followedSis: DoLifecycleSi[] = [];
    for (const co of new Set([...companyOf.values()].filter((n) => Number.isFinite(n) && n > 0))) {
      // eslint-disable-next-line no-await-in-loop -- one company at a time; a page is almost always one company's
      const followed = await toFollowInvoicesOf(sb, co, lines.filter((l) => companyOf.get(l.delivery_order_id) === co));
      if (!followed.ok) throw new Error(`gifts to follow: ${followed.reason}`);
      followedByCompany.set(co, followed.byDoItem);
      for (const l of lines) {
        for (const s of followed.byDoItem.get(l.id) ?? []) {
          invoicedSiByDo.set(l.delivery_order_id, (invoicedSiByDo.get(l.delivery_order_id) ?? new Set<string>()).add(s.invoiceNumber));
          followedSis.push({ delivery_order_id: l.delivery_order_id, invoice_date: s.invoiceDate, created_at: s.createdAt });
        }
      }
    }
    if (followedSis.length > 0) lifecycleByDo = doLifecycleFrom(rows.map((r) => r.id), [...lifecycleSis, ...followedSis], lifecycleDrs);
    const byLine = (await chainRead)();
    for (const l of lines) {
      const list = byLine.get(l.id);
      if (list) chainsByDo.set(l.delivery_order_id, [...(chainsByDo.get(l.delivery_order_id) ?? []), ...list]);
    }
  }
  const showFinance = canViewScmFinance(c);
  const deliveryOrders = rows.map((r) => {
    const row: Record<string, unknown> = {
      ...r,
      has_children: childIds.has(r.id),
      lifecycle_state: lifecycleByDo.get(r.id) ?? 'shipped',
      so_processing_date: soProcByDoc.get((r.so_doc_no as string | null) ?? '') ?? null,
      source_pos: headerPos(sourceTraceByDo.get(r.id)?.pos ?? [], chainsByDo.get(r.id)),
      source_chains: chainsByDo.get(r.id) ?? [],
      source_sos: [...(sourceSosByDo.get(r.id) ?? [])].sort(),
      source_adj: (sourceTraceByDo.get(r.id)?.adjQty ?? 0) > 0,
      invoiced_si_nos: sortedNos(invoicedSiByDo.get(r.id)),
      return_nos: sortedNos(returnedDrByDo.get(r.id)),
    };
    if (!showFinance) for (const k of DO_FINANCE_KEYS) delete row[k];
    return row;
  });
  return { rows: deliveryOrders as Array<{ id: string } & Record<string, unknown>>, mrp: mrpRun.p ? (await mrpRun.p).meta : null, followed: followedByCompany };
}
