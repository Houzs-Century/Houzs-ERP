import type { Context } from 'hono';
import { scopeToCompany } from './companyScope';
import { chunkIn } from './paginate-all';
import { effectiveSoDelivery } from '../shared';

/** Order statuses on which a READY line no longer reserves stock — the same
 *  five GET /inventory/reservations uses (pinned equal in duplicatedDecisionPins).
 *  DRAFT is absent: a draft order still reserves.
 *  Includes CANCELLED and CLOSED, so a claim read through this never names a
 *  dead order. */
export const READY_CLAIM_SO_DONE: ReadonlySet<string> = new Set(['DELIVERED', 'INVOICED', 'CLOSED', 'CANCELLED', 'SHIPPED']);

/** True when a READY line on an order in this status still holds stock. */
export const isLiveReadyClaimStatus = (soStatus: string | null): boolean =>
  !READY_CLAIM_SO_DONE.has((soStatus ?? '').toUpperCase());

/** A live READY sales-order line pinned to a batch (= a PO number, mig 0120). */
export type ReadyBatchClaim = {
  soItemId: string;
  soDocNo: string;
  itemCode: string;
  batchNo: string;
  qty: number;
  deliveryDate: string | null;
};

type ClaimRow = { id: string; doc_no: string; item_code: string | null; stock_qty_ready: number | null; allocated_batch_no: string };
type SoRow = { doc_no: string; status: string | null; customer_delivery_date: string | null; amended_delivery_date: string | null };

/** The live READY lines pinned to any of `batchNos` in the active company — the
 *  reservations route's batch rule (allocated_batch_no = the lot's batch_no).
 *  Bucket-level READY claims name no PO and are not returned. Throws on a
 *  failed read so a caller can tell "unknown" from "none". */
export async function readyBatchClaims(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Hono route context; only the company var is read
  c: Context<any>,
  batchNos: string[],
): Promise<ReadyBatchClaim[]> {
  const wanted = [...new Set(batchNos.filter(Boolean))];
  if (wanted.length === 0) return [];
  const lines = await chunkIn<ClaimRow>(wanted, (batch, from, to) => scopeToCompany(
    sb.from('mfg_sales_order_items')
      .select('id, doc_no, item_code, stock_qty_ready, allocated_batch_no')
      .eq('stock_status', 'READY')
      .eq('cancelled', false), c,
  ).in('allocated_batch_no', batch).order('id').range(from, to));
  if (lines.error) throw new Error(`ready batch claims read failed: ${lines.error.message}`);
  if (lines.data.length === 0) return [];
  const docs = [...new Set(lines.data.map((r) => r.doc_no))];
  const heads = await chunkIn<SoRow>(docs, (batch, from, to) => scopeToCompany(
    sb.from('mfg_sales_orders').select('doc_no, status, customer_delivery_date, amended_delivery_date'), c,
  ).in('doc_no', batch).order('doc_no').range(from, to));
  if (heads.error) throw new Error(`ready batch claim orders read failed: ${heads.error.message}`);
  const liveSo = new Map<string, SoRow>();
  for (const h of heads.data) if (isLiveReadyClaimStatus(h.status)) liveSo.set(h.doc_no, h);
  const out: ReadyBatchClaim[] = [];
  for (const r of lines.data) {
    const so = liveSo.get(r.doc_no);
    const itemCode = (r.item_code ?? '').trim();
    if (!so || !itemCode) continue;
    out.push({
      soItemId: r.id,
      soDocNo: r.doc_no,
      itemCode,
      batchNo: r.allocated_batch_no,
      qty: Number(r.stock_qty_ready ?? 0),
      deliveryDate: effectiveSoDelivery(so),
    });
  }
  return out;
}
