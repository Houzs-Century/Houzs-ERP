
import { chunkIn, paginateAll } from './paginate-all';
import { DO_SHIPPED_STATES } from '../shared/do-shipped-states';
import { isServiceLine } from '../shared/service-sku';

/** One flagged document — a posted/shipped doc with no matching movement. */
export type LedgerIssue = { docType: string; id: string; docNo: string; status: string; companyId: number | null };

/** Full reconcile result; same shape the /reconcile route has always returned. */
export type ReconcileResult = { asOf: string; issueCount: number; issues: LedgerIssue[]; truncated: boolean };

const DO_SHIPPED: readonly string[] = DO_SHIPPED_STATES;

type DocRow = Record<string, string | number | null | undefined>;

async function withOnlyServiceLines(sb: Parameters<typeof reconcileLedger>[0], table: string, parentCol: string, ids: string[]): Promise<Set<string>> {
  const { data, error, truncated } = await chunkIn<DocRow>(ids, (batch, from, to) => sb
    .from(table)
    .select(`id, ${parentCol}, item_group, item_code`)
    .in(parentCol, batch)
    .order('id')
    .range(from, to));
  if (error) throw new Error(error.message);
  if (truncated) throw new Error(`${table}: too many lines to read whole`);
  const withGoods = new Set<string>();
  const withLines = new Set<string>();
  for (const l of data) {
    const parent = String(l[parentCol] ?? '');
    withLines.add(parent);
    if (!isServiceLine({ itemGroup: l.item_group as string | null, itemCode: l.item_code as string | null })) withGoods.add(parent);
  }
  return new Set([...withLines].filter((id) => !withGoods.has(id)));
}

/**
 * Posted documents whose stock never moved. Two kinds never move any and are left
 * out: paper copied from AutoCount (`migrated_no_stock`; its stock came in as the
 * opening balance) and documents that hold only services. A document without lines
 * is still listed.
 *
 * Run the read-only ledger reconcile sweep against the scm-schema supabase
 * client. `sb` is a supabase-js client already scoped to the `scm` schema
 * (getSupabaseService(env) — db.schema='scm'), the same one the route uses.
 */
export async function reconcileLedger(sb: any, companyId: number | null | undefined): Promise<ReconcileResult> {
  const withCo = (q: any) => (companyId != null ? q.eq('company_id', companyId) : q);
  const moves = await paginateAll<{ source_doc_type: string | null; source_doc_id: string | null }>((from, to) => withCo(sb
    .from('inventory_movements')
    .select('source_doc_type, source_doc_id')).order('id')
    .range(from, to));
  const { data: movRows, error: movErr } = moves;
  if (movErr) throw new Error(movErr.message);
  const hasMov = new Set<string>();
  for (const m of (movRows ?? []) as Array<{ source_doc_type: string | null; source_doc_id: string | null }>) {
    if (m.source_doc_id) hasMov.add(`${m.source_doc_type}::${m.source_doc_id}`);
  }

  const issues: LedgerIssue[] = [];
  const flag = (docType: string, movType: string, rows: DocRow[], numCol: string) => {
    for (const r of rows) {
      const id = (r.id as string) ?? '';
      if (id && !hasMov.has(`${movType}::${id}`)) {
        issues.push({ docType, id, docNo: (r[numCol] as string) ?? id, status: (r.status as string) ?? '', companyId: r.company_id == null ? null : Number(r.company_id) });
      }
    }
  };

  const [
    grnsR, dosR, prsR, drsR,
    transfersR, csNotesR, csReturnsR, pcReceivesR, pcReturnsR,
  ] = await Promise.all([
    paginateAll<DocRow>((from, to) => withCo(sb.from('grns').select('id, grn_number, status, company_id').eq('status', 'POSTED').eq('migrated_no_stock', false)).order('id').range(from, to)),
    paginateAll<DocRow>((from, to) => withCo(sb.from('delivery_orders').select('id, do_number, status, company_id').in('status', DO_SHIPPED).eq('migrated_no_stock', false)).order('id').range(from, to)),
    paginateAll<DocRow>((from, to) => withCo(sb.from('purchase_returns').select('id, return_number, status, company_id').neq('status', 'CANCELLED')).order('id').range(from, to)),
    paginateAll<DocRow>((from, to) => withCo(sb.from('delivery_returns').select('id, return_number, status, company_id').neq('status', 'CANCELLED')).order('id').range(from, to)),
    paginateAll<DocRow>((from, to) => withCo(sb.from('stock_transfers').select('id, transfer_no, status, company_id').eq('status', 'POSTED')).order('id').range(from, to)),
    paginateAll<DocRow>((from, to) => withCo(sb.from('consignment_delivery_orders').select('id, do_number, status, company_id').in('status', DO_SHIPPED)).order('id').range(from, to)),
    paginateAll<DocRow>((from, to) => withCo(sb.from('consignment_delivery_returns').select('id, return_number, status, company_id').neq('status', 'CANCELLED')).order('id').range(from, to)),
    paginateAll<DocRow>((from, to) => withCo(sb.from('purchase_consignment_receives').select('id, receive_number, status, company_id').neq('status', 'CANCELLED')).order('id').range(from, to)),
    paginateAll<DocRow>((from, to) => withCo(sb.from('purchase_consignment_returns').select('id, return_number, status, company_id').neq('status', 'CANCELLED')).order('id').range(from, to)),
  ]);

  const all = [moves, grnsR, dosR, prsR, drsR, transfersR, csNotesR, csReturnsR, pcReceivesR, pcReturnsR];
  const failed = all.find((r) => r.error);
  if (failed?.error) throw new Error(failed.error.message);

  flag('GRN', 'GRN', (grnsR.data ?? []) as DocRow[], 'grn_number');
  flag('Delivery Order', 'DO', (dosR.data ?? []) as DocRow[], 'do_number');
  flag('Purchase Return', 'PURCHASE_RETURN', (prsR.data ?? []) as DocRow[], 'return_number');
  flag('Delivery Return', 'DR', (drsR.data ?? []) as DocRow[], 'return_number');
  flag('Stock Transfer', 'STOCK_TRANSFER', (transfersR.data ?? []) as DocRow[], 'transfer_no');
  flag('Consignment Note', 'CS_DO', (csNotesR.data ?? []) as DocRow[], 'do_number');
  flag('Consignment Return', 'CS_DR', (csReturnsR.data ?? []) as DocRow[], 'return_number');
  flag('PC Receive', 'PC_RECEIVE', (pcReceivesR.data ?? []) as DocRow[], 'receive_number');
  flag('PC Return', 'PC_RETURN', (pcReturnsR.data ?? []) as DocRow[], 'return_number');

  const idsOf = (docType: string) => issues.filter((i) => i.docType === docType).map((i) => i.id);
  const [grnFees, doFees] = await Promise.all([
    withOnlyServiceLines(sb, 'grn_items', 'grn_id', idsOf('GRN')),
    withOnlyServiceLines(sb, 'delivery_order_items', 'delivery_order_id', idsOf('Delivery Order')),
  ]);
  const open = issues.filter((i) => !(i.docType === 'GRN' ? grnFees : i.docType === 'Delivery Order' ? doFees : new Set()).has(i.id));

  return { asOf: new Date().toISOString(), issueCount: open.length, issues: open, truncated: all.some((r) => r.truncated) };
}
