import { chunkIn, UUID_CHUNK } from './paginate-all';
import { readFailureError } from './read-failure';

type ReadError = { message: string; code?: string } | null;
export type FlowRead<T> = { data: T[]; error: ReadError };

export type SoFlowDo = {
  id: string;
  so_doc_no: string | null;
  do_number: string | null;
  do_date: string | null;
  created_at: string | null;
  status: string | null;
  dispatched_at: string | null;
  delivered_at: string | null;
  company_id: number | null;
};
export type SoFlowInvoice = {
  id: string;
  so_doc_no: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  created_at: string | null;
};
export type SoFlowReturn = {
  delivery_order_id: string | null;
  return_number: string | null;
  return_date: string | null;
  created_at: string | null;
  company_id: number | null;
};

/** The documents raised after a set of sales orders. `dos` holds every status,
 *  cancelled included; `invoices` and `returns` leave cancelled ones out. */
export type SoFlowDocs = { dos: SoFlowDo[]; invoices: SoFlowInvoice[]; returns: SoFlowReturn[] };
export type SoFlowReads = {
  dos: Promise<FlowRead<SoFlowDo>>;
  invoices: Promise<FlowRead<SoFlowInvoice>>;
  returns: Promise<FlowRead<SoFlowReturn>>;
};

export const isLiveDo = (d: { status: string | null }): boolean => d.status != null && d.status !== 'CANCELLED';

/** Start the three reads once, so every reader of the same orders shares them. */
export function startSoFlowReads(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped SCM client every engine passes around
  sb: any,
  docNos: readonly string[],
): SoFlowReads {
  const ids = [...new Set(docNos.filter(Boolean))];
  const dos: Promise<FlowRead<SoFlowDo>> = chunkIn<SoFlowDo>(ids, (batch, from, to) => sb.from('delivery_orders')
    .select('id, so_doc_no, do_number, do_date, created_at, status, dispatched_at, delivered_at, company_id')
    .in('so_doc_no', batch).order('so_doc_no').order('id').range(from, to));
  const invoices: Promise<FlowRead<SoFlowInvoice>> = chunkIn<SoFlowInvoice>(ids, (batch, from, to) => sb.from('sales_invoices')
    .select('id, so_doc_no, invoice_number, invoice_date, created_at')
    .in('so_doc_no', batch).neq('status', 'CANCELLED').order('so_doc_no').order('id').range(from, to));
  const returns: Promise<FlowRead<SoFlowReturn>> = dos.then((r) => chunkIn<SoFlowReturn>(r.data.map((d) => d.id), (batch, from, to) => sb.from('delivery_returns')
    .select('delivery_order_id, return_number, return_date, created_at, company_id')
    .in('delivery_order_id', batch).neq('status', 'CANCELLED').order('id').range(from, to), UUID_CHUNK));
  return { dos, invoices, returns };
}

/** The three answers, or the load failure a status badge must raise instead of guessing. */
export async function settleSoFlow(reads: SoFlowReads): Promise<SoFlowDocs> {
  const [dos, invoices, returns] = await Promise.all([reads.dos, reads.invoices, reads.returns]);
  const failed = dos.error ?? invoices.error ?? returns.error;
  if (failed) throw readFailureError('so_lifecycle', failed);
  return { dos: dos.data, invoices: invoices.data, returns: returns.data };
}
