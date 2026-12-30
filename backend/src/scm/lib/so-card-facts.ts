import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { rowsInCompany, scopeToCompany } from './companyScope';
import { chunkIn } from './paginate-all';
import type { SoFlowReads } from './so-flow-docs';

/** One delivery order as the SO card reads it. */
export type SoCardDo = {
  number: string;
  status: string;
  dispatched_at: string | null;
  delivered_at: string | null;
};

/** One service line of the order, with whether it sits on a delivered delivery order. */
export type SoCardServiceLine = { item_code: string | null; done: boolean };

/** What the mobile SO card needs beyond the list row, as stored facts with no wording. */
export type SoCardFacts = {
  goods_total: number;
  goods_ready: number;
  last_do: SoCardDo | null;
  last_do_cancelled: boolean;
  on_hold: boolean;
  hold_reason: string | null;
  message_status: string | null;
  cancel_requested: boolean;
  returned: boolean;
  service_only: boolean;
  service_lines: SoCardServiceLine[];
};

export type SoCardItemRow = {
  id: string;
  doc_no: string;
  item_group: string | null;
  item_code: string | null;
  stock_status: string | null;
  qty: number | string | null;
};

export type SoCardDoRow = {
  id: string;
  so_doc_no: string | null;
  do_number: string | null;
  status: string | null;
  dispatched_at: string | null;
  delivered_at: string | null;
  created_at: string | null;
};

export type SoCardHeaderRow = {
  doc_no: string;
  on_hold: boolean | null;
  hold_reason: string | null;
  delivery_message_status: string | null;
};

export type SoCardDeliveredLine = { so_item_id: string | null; qty: number | string | null };

const isService = (group: string | null): boolean => (group ?? '').trim().toLowerCase() === 'service';
const num = (v: number | string | null): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** Combine already-read rows into the card facts per sales order. Pure: no I/O. */
export function assembleSoCardFacts(input: {
  docNos: readonly string[];
  items: readonly SoCardItemRow[];
  deliveryOrders: readonly SoCardDoRow[];
  headers: readonly SoCardHeaderRow[];
  cancelRequestedDocNos: ReadonlySet<string>;
  returnedDoIds: ReadonlySet<string>;
  deliveredServiceLines: readonly SoCardDeliveredLine[];
}): Map<string, SoCardFacts> {
  const itemsByDoc = new Map<string, SoCardItemRow[]>();
  for (const it of input.items) {
    const list = itemsByDoc.get(it.doc_no) ?? [];
    list.push(it);
    itemsByDoc.set(it.doc_no, list);
  }
  const dosByDoc = new Map<string, SoCardDoRow[]>();
  for (const d of input.deliveryOrders) {
    if (!d.so_doc_no) continue;
    const list = dosByDoc.get(d.so_doc_no) ?? [];
    list.push(d);
    dosByDoc.set(d.so_doc_no, list);
  }
  const headerByDoc = new Map(input.headers.map((h) => [h.doc_no, h]));
  const deliveredByItem = new Map<string, number>();
  for (const l of input.deliveredServiceLines) {
    if (!l.so_item_id) continue;
    deliveredByItem.set(l.so_item_id, (deliveredByItem.get(l.so_item_id) ?? 0) + num(l.qty));
  }

  const out = new Map<string, SoCardFacts>();
  for (const docNo of input.docNos) {
    const items = itemsByDoc.get(docNo) ?? [];
    const allDos = [...(dosByDoc.get(docNo) ?? [])].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''));
    const liveDos = allDos.filter((d) => (d.status ?? '').toUpperCase() !== 'CANCELLED');
    const last = liveDos.at(-1) ?? null;
    const header = headerByDoc.get(docNo) ?? null;
    const serviceItems = items.filter((it) => isService(it.item_group));
    out.set(docNo, {
      goods_total: items.reduce((a, it) => a + num(it.qty), 0),
      goods_ready: items.filter((it) => it.stock_status === 'READY').reduce((a, it) => a + num(it.qty), 0),
      last_do: last && last.do_number
        ? { number: last.do_number, status: (last.status ?? '').toUpperCase(), dispatched_at: last.dispatched_at, delivered_at: last.delivered_at }
        : null,
      last_do_cancelled: liveDos.length === 0 && allDos.length > 0,
      on_hold: header?.on_hold === true,
      hold_reason: header?.hold_reason ?? null,
      message_status: header?.delivery_message_status ?? null,
      cancel_requested: input.cancelRequestedDocNos.has(docNo),
      returned: allDos.some((d) => input.returnedDoIds.has(d.id)),
      service_only: items.length > 0 && serviceItems.length === items.length,
      service_lines: serviceItems.map((it) => ({
        item_code: it.item_code,
        done: num(it.qty) > 0 && (deliveredByItem.get(it.id) ?? 0) >= num(it.qty),
      })),
    });
  }
  return out;
}

/** Assemble the card facts of one page of sales orders from the list's own reads
 *  (`shared`), reading only the open cancel requests here. */
export async function loadSoCardFacts(
  sb: Variables['supabase'],
  c: Context<{ Bindings: Env; Variables: Variables }>,
  docNos: readonly string[],
  items: readonly SoCardItemRow[],
  shared: {
    flow: SoFlowReads;
    headers: PromiseLike<ReadonlyArray<SoCardHeaderRow & { company_id: number | null }>>;
    doLines: PromiseLike<ReadonlyArray<SoCardDeliveredLine & { delivery_order_id: string | null; company_id: number | null }>>;
  },
): Promise<Map<string, SoCardFacts>> {
  if (docNos.length === 0) return new Map();
  const [cancelRes, dos, returns, headers, doLines] = await Promise.all([
    chunkIn<{ doc_number: string }>(docNos, (batch, from, to) => scopeToCompany(sb.from('document_cancel_requests')
      .select('doc_number')
      .eq('doc_type', 'SO').eq('status', 'REQUESTED')
      .in('doc_number', batch), c).order('id').range(from, to)),
    shared.flow.dos,
    shared.flow.returns,
    shared.headers,
    shared.doLines,
  ]);
  const deliveryOrders = rowsInCompany(dos.data, c);
  const delivered = new Set(deliveryOrders.filter((d) => (d.status ?? '').toUpperCase() === 'DELIVERED').map((d) => d.id));
  const serviceItemIds = new Set(items.filter((it) => isService(it.item_group)).map((it) => it.id));
  return assembleSoCardFacts({
    docNos,
    items,
    deliveryOrders,
    headers: rowsInCompany(headers, c),
    cancelRequestedDocNos: new Set(cancelRes.data.map((r) => r.doc_number)),
    returnedDoIds: new Set(rowsInCompany(returns.data, c).map((r) => r.delivery_order_id ?? '')),
    deliveredServiceLines: rowsInCompany(doLines, c).filter((l) => l.so_item_id != null && serviceItemIds.has(l.so_item_id)
      && l.delivery_order_id != null && delivered.has(l.delivery_order_id)),
  });
}
