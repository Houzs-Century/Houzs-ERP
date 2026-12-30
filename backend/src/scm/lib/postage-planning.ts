import { DO_ARRIVED_STATES } from '../shared/do-shipped-states';
import { isServiceLine } from '../shared/service-sku';
import { soCanRaiseDo } from '../shared/so-deliverable-states';
import { boardDeliverableByDoc } from './board-deliverable';
import { companyCodeMap, scopeToAllowedCompanies, type CompanyScopeCtx } from './companyScope';
import type { BoardDo } from './delivery-board-maps';
import { isSmallGoods } from './delivery-invoice-flow';
import { lorryDosOnly } from './delivery-type';
import { chunkIn } from './paginate-all';
import { draftQtyByDoc } from './so-gone-by-post';

/** The company whose accessories go by courier (TMS Backend requirements, section 3). */
export const POSTAGE_COMPANY_CODE = 'HOUZS' as const;

const ARRIVED = new Set<string>(DO_ARRIVED_STATES);

/** One SO line and how many of it no shipped DO has taken. */
export type LeftLine = { docNo: string; itemGroup: string | null; itemCode: string | null; left: number };

/** PURE. The orders whose goods still to deliver are all accessories, with some not yet on a draft postage DO. */
export function accessoriesLeftDocs(lines: readonly LeftLine[], draftPostage: ReadonlyMap<string, number>): Set<string> {
  const goods = new Map<string, number>();
  const large = new Set<string>();
  for (const l of lines) {
    if (l.left <= 0 || isServiceLine(l)) continue;
    goods.set(l.docNo, (goods.get(l.docNo) ?? 0) + l.left);
    if (!isSmallGoods(l)) large.add(l.docNo);
  }
  return new Set([...goods].filter(([doc, left]) => !large.has(doc) && left > (draftPostage.get(doc) ?? 0)).map(([doc]) => doc));
}

/**
 * PURE. Does what is left of this order belong in Postage Planning instead of the lorry tabs? A lorry DO that has not
 * arrived keeps the order with the lorries, so making one is how staff send the accessories by lorry after all.
 */
export function leftGoesByPost(o: { companyCode: string | null; status: string; accessoriesLeft: boolean; lorryDos: readonly BoardDo[] }): boolean {
  return o.companyCode === POSTAGE_COMPANY_CODE && o.accessoriesLeft && o.status !== 'DELIVERED' && soCanRaiseDo(o.status, null)
    && o.lorryDos.every((d) => ARRIVED.has(d.status));
}

/** Which of these orders have only accessories to deliver and no lorry DO, so a lorry's day map has no stop for them. Throws on a failed read. */
export async function sosOnlyToPost(
  c: CompanyScopeCtx,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped SCM client
  sb: any,
  sos: ReadonlyArray<{ docNo: string; companyId: number | null; status: string | null }>,
): Promise<Set<string>> {
  const codes = companyCodeMap(c);
  const own = sos.filter((o) => codes.get(Number(o.companyId)) === POSTAGE_COMPANY_CODE);
  const docNos = own.map((o) => o.docNo);
  if (docNos.length === 0) return new Set();
  const [deliverable, drafted, dos] = await Promise.all([
    boardDeliverableByDoc(sb, docNos),
    draftQtyByDoc(c, sb, docNos),
    chunkIn<{ so_doc_no: string }>(docNos, (batch, from, to) =>
      lorryDosOnly(scopeToAllowedCompanies(sb.from('delivery_orders').select('id, so_doc_no'), c).in('so_doc_no', batch).neq('status', 'CANCELLED')).order('id').range(from, to)),
  ]);
  if (dos.error || dos.truncated) throw new Error('Could not read the DOs of these SOs.');
  const accessoriesLeft = accessoriesLeftDocs(deliverable.leftLines, drafted.postage);
  const onLorry = new Set(dos.data.map((d) => d.so_doc_no));
  return new Set(own.filter((o) => !onLorry.has(o.docNo) && leftGoesByPost({
    companyCode: POSTAGE_COMPANY_CODE, status: String(o.status ?? '').toUpperCase(), accessoriesLeft: accessoriesLeft.has(o.docNo), lorryDos: [],
  })).map((o) => o.docNo));
}
