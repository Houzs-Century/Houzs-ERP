import { DO_NOT_DELIVERED_IN_LIST } from '../shared/do-shipped-states';
import { advanceSoGeneration } from './so-generation';
import { recordSoAudit } from './so-audit';
import { goodsArrived, type GoodsCarrier } from './so-goods-arrived';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */
type Db = any;

export type SoUndeliverOutcome =
  | 'stepped_back'
  | 'not_delivered'
  | 'still_delivered'
  | 'conflict'
  | 'read_failed';

/** `parcel`: the DO taken back is a postage DO. Its goods are on the way again, so the SO is not Delivered whatever its other DOs say. */
export async function stepSoBackFromDelivered(
  sb: Db,
  p: { soDocNo: string | null; companyId: number; actorId: string | null; doNumber: string; parcel: boolean },
): Promise<SoUndeliverOutcome> {
  if (!p.soDocNo) return 'not_delivered';
  const { data: so, error: soErr } = await sb.from('mfg_sales_orders')
    .select('status').eq('doc_no', p.soDocNo).eq('company_id', p.companyId).maybeSingle();
  if (soErr) return 'read_failed';
  if ((so as { status?: string | null } | null)?.status !== 'DELIVERED') return 'not_delivered';

  if (!p.parcel) {
    const { data: dos, error: doErr } = await sb.from('delivery_orders')
      .select('status, customer_delivered_date, delivery_type')
      .eq('so_doc_no', p.soDocNo).eq('company_id', p.companyId)
      .not('status', 'in', DO_NOT_DELIVERED_IN_LIST);
    if (doErr) return 'read_failed';
    if (goodsArrived((dos ?? []) as GoodsCarrier[], [])) return 'still_delivered';
  }

  const gen = await advanceSoGeneration(sb, p.soDocNo, { status: 'SHIPPED' }, { status: 'DELIVERED' });
  if (!gen.applied) return 'conflict';
  const note = `Auto: ${p.doNumber} taken back from Delivered — the order is shipped, not yet delivered`;
  await sb.from('mfg_so_status_changes').insert({
    company_id: p.companyId, doc_no: p.soDocNo, from_status: 'DELIVERED', to_status: 'SHIPPED',
    changed_by: p.actorId, notes: note,
  });
  await recordSoAudit(sb, {
    docNo: p.soDocNo, action: 'UPDATE_STATUS', actorId: p.actorId,
    fieldChanges: [{ field: 'status', from: 'DELIVERED', to: 'SHIPPED' }],
    statusSnapshot: 'SHIPPED', source: 'automation', note,
  });
  return 'stepped_back';
}
