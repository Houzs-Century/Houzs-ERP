import type { Context } from 'hono';
import { getSql, resolveDatabaseUrl } from '../../db/pg';
import type { Env, Variables } from '../env';
import { isServiceLine } from '../shared';
import { houzsCompanyId, scopeToCompanyId } from './companyScope';
import { deliverableSoLines, type PickerLine } from './deliverable-so-lines';
import { isDocumentHeld } from './document-hold';
import { chunkIn } from './paginate-all';
import { asHouzs, docsInPostagePlanning } from './postage-planning-rows';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type StoredStock = { id: string; stock_status: string | null; stock_qty_ready: number | null };

/** An SO whose Postage Confirm is not sent, and why in words for staff. */
export type PostageNotSent = { docNo: string; reason: 'postage_short' | 'postage_not_open'; detail: string };
export type PostageConfirmCheck = { ok: true; send: string[]; notSent: PostageNotSent[] } | { ok: false; what: string };

/** PURE. How many of this line have no stock set aside, by the last allocation. */
export function shortOf(line: Pick<PickerLine, 'remaining' | 'notReady'>, stored: Pick<StoredStock, 'stock_status' | 'stock_qty_ready'> | undefined): number {
  const status = line.notReady?.status ?? stored?.stock_status;
  const ready = status === 'READY' || status === 'PARTIAL' ? Number(stored?.stock_qty_ready ?? 0) : 0;
  return Math.max(line.notReady ? 1 : 0, line.remaining - ready);
}

/**
 * Which of these SOs may be sent Postage Confirm at this moment: still in Postage Planning, not on hold, with a Processing
 * Date, and stock set aside for all of its goods still to deliver. Sending sets "Done Postage", which is what holds the stock.
 */
export async function checkPostageConfirm(c: Ctx, docNos: string[]): Promise<PostageConfirmCheck> {
  const companyId = houzsCompanyId(c);
  if (docNos.length === 0) return { ok: true, send: [], notSent: [] };
  if (companyId == null) return { ok: false, what: 'the companies' };
  const sb = c.get('supabase');
  const [inTab, heads, stock, picker] = await Promise.all([
    docsInPostagePlanning(c, docNos),
    chunkIn<{ doc_no: string; status: string | null; on_hold: boolean | null; processing_date: string | null }>(docNos, (batch, from, to) =>
      scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, status, on_hold, processing_date'), companyId).in('doc_no', batch).order('doc_no').range(from, to)),
    chunkIn<StoredStock>(docNos, (batch, from, to) =>
      scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, stock_status, stock_qty_ready'), companyId).in('doc_no', batch).eq('cancelled', false).order('id').range(from, to)),
    deliverableSoLines(sb, asHouzs(c, companyId), () => getSql(resolveDatabaseUrl(c.env)), docNos),
  ]);
  if ('err' in inTab) return { ok: false, what: 'Postage Planning' };
  if (heads.error || heads.truncated) return { ok: false, what: 'the SOs' };
  if (stock.error || stock.truncated) return { ok: false, what: 'the stock of the SO lines' };
  const goods = picker.filter((l) => l.remaining > 0 && !isServiceLine(l));
  if ([...inTab.ok].some((docNo) => !goods.some((l) => l.docNo === docNo))) return { ok: false, what: 'the SO lines' };

  const headOf = new Map(heads.data.map((h) => [h.doc_no, h]));
  const stockOf = new Map(stock.data.map((s) => [s.id, s]));
  const send: string[] = [];
  const notSent: PostageNotSent[] = [];
  for (const docNo of docNos) {
    const head = headOf.get(docNo);
    if (!head || !inTab.ok.has(docNo)) { notSent.push({ docNo, reason: 'postage_not_open', detail: 'not in Postage Planning any more, refresh the page' }); continue; }
    if (isDocumentHeld(head)) { notSent.push({ docNo, reason: 'postage_not_open', detail: 'on hold' }); continue; }
    if (!head.processing_date) { notSent.push({ docNo, reason: 'postage_not_open', detail: 'no Processing Date, so no stock is set aside' }); continue; }
    const short = goods.filter((l) => l.docNo === docNo).map((l) => ({ l, qty: shortOf(l, stockOf.get(l.soItemId)) })).filter((x) => x.qty > 0);
    if (short.length === 0) { send.push(docNo); continue; }
    notSent.push({ docNo, reason: 'postage_short', detail: `short of ${short.map(({ l, qty }) => `${l.description?.trim() || l.itemCode} x${qty}`).join(', ')}` });
  }
  return { ok: true, send, notSent };
}
