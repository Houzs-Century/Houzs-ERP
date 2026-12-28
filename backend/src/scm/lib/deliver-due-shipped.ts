// ----------------------------------------------------------------------------
// deliver-due-shipped — the daily LOCAL "actually delivered" sweep.
//
// Owner 2026-10-27. so-delivery-sync now only SHIPS an order (status SHIPPED)
// when a delivery order covers it; it never delivers. A LOCAL (non-East-Malaysia,
// non-Singapore) order becomes DELIVERED only once the delivery has actually
// happened, which the ERP reads as three facts together — the same "fully
// dispatched" test the driver run-sheet uses (frontend runSheetDispatch):
//
//   1. the order is SHIPPED (a covering DO exists — goods are out),
//   2. the day that DO is planned for (plannedDayOf) has PASSED, and
//   3. a driver is assigned to it.
//
// 到日子 + 有 DO + 有司机 = 已送达. The one-day lag (a delivery on day D reads
// DELIVERED from D+1) is intended: "今天以前的日期 = 已送货".
//
// East Malaysia (Sabah / Sarawak / Labuan) and Singapore are NEVER swept here
// (delivery-arrival.ts says why), so this sweep never wrongly delivers an
// in-transit EM/SG order.
//
// Runs alone in the daily 10:10 cron slot (index.ts, 10 2 * * *; owner
// 2026-12-21). Best-effort + idempotent: one SO's failure never blocks the
// rest, and a re-run only flips what is now eligible, oldest delivery first.
// The final invoice at delivery (when a company's deposit-invoice flow is on)
// is raised here, at the real delivery, instead of at ship-out.
// ----------------------------------------------------------------------------

import { lorryDosOnly } from './delivery-type';
import { DO_NOT_DELIVERED_IN_LIST } from '../shared/do-shipped-states';
import { recordSoAudit } from './so-audit';
import { advanceSoGeneration } from './so-generation';
import { autoFinalInvoiceBestEffort, type RunLimit } from './auto-final-invoice';
import { deliveriesWithDriver, isLocalDeliveryGeography, isShippedOrderDeliveredNow, plannedDayOf, type DeliveryDates } from './delivery-arrival';
import { chunkIn, inList, paginateAll } from './paginate-all';
import { sosWithPostageOnTheWay } from './so-postage-on-the-way';

/** The history row's actor when the daily 10:10 job (index.ts, cron 10 2 * * *) delivers an order. */
export const DELIVER_DUE_ACTOR = 'System (daily 10:10 deliver-due job)';

export type DeliverDueResult = { scanned: number; delivered: number; skipped: number };

type ShippedOrder = { doc_no: string; company_id: number; customer_state: string | null; customer_country: string | null };
type Delivery = { id: string; so_doc_no: string; driver_id: string | null } & Pick<DeliveryDates, 'do_date' | 'customer_delivery_date'>;
type DueOrder = { order: ShippedOrder; day: string };

async function dueInCompany(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose scm client, like the sweep below
  sb: any,
  companyId: number,
  orders: readonly ShippedOrder[],
  today: string,
): Promise<DueOrder[]> {
  const dos = await chunkIn<Delivery>(orders.map((o) => o.doc_no), (part, from, to) => lorryDosOnly(sb
    .from('delivery_orders')
    .select('id, so_doc_no, do_date, customer_delivery_date, driver_id')
    .eq('company_id', companyId))
    .filter('so_doc_no', 'in', inList(part))
    .not('status', 'in', DO_NOT_DELIVERED_IN_LIST)
    .order('id')
    .range(from, to));
  if (dos.error) throw new Error(`deliveries of company ${companyId}: ${dos.error.message}`);
  const latest = new Map<string, Delivery>();
  for (const d of dos.data) {
    const known = latest.get(d.so_doc_no);
    if (!known || (plannedDayOf(d) ?? '') > (plannedDayOf(known) ?? '')) latest.set(d.so_doc_no, d);
  }

  const driven = await deliveriesWithDriver(sb, companyId, [...latest.values()]);
  if (!driven.ok) throw new Error(driven.reason);
  const parcels = await sosWithPostageOnTheWay(sb, companyId);
  if (!parcels) throw new Error(`postage deliveries of company ${companyId}: read failed`);

  return orders.flatMap((order) => {
    if (parcels.has(order.doc_no)) return [];
    const d = latest.get(order.doc_no);
    const day = d ? plannedDayOf(d) : null;
    if (!d || !day || !isShippedOrderDeliveredNow({ plannedDay: day, today, hasDriver: driven.ids.has(d.id) })) return [];
    return [{ order, day }];
  });
}

/** Flip every eligible LOCAL SHIPPED order to DELIVERED and raise its final
 *  invoice, oldest delivery first. `today` is YYYY-MM-DD (Malaysia). It goes no
 *  further than `limit`: the run has to end between two orders, never inside
 *  one, and the rest go tomorrow. A failed read throws, so the run shows as
 *  failed instead of as a quiet day. */
export async function deliverDueShippedOrders(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose scm client, like advanceSoGeneration and the other cron helpers
  sb: any,
  today: string,
  actorId: string | null,
  limit: RunLimit,
): Promise<DeliverDueResult> {
  const { data: soRaw, error: soErr, truncated } = await paginateAll<ShippedOrder>((from, to) => sb
    .from('mfg_sales_orders')
    .select('doc_no, company_id, customer_state, customer_country')
    .eq('status', 'SHIPPED')
    .order('doc_no')
    .range(from, to));
  if (soErr) throw new Error(`shipped orders: ${soErr.message}`);
  // eslint-disable-next-line no-console
  if (truncated) console.warn('[deliver-due-shipped] more SHIPPED orders than one paged read; the rest wait for the next run');
  const sos = (soRaw ?? []).filter((s) => isLocalDeliveryGeography(s.customer_state, s.customer_country));

  const due: DueOrder[] = [];
  for (const companyId of new Set(sos.map((s) => s.company_id))) {
    due.push(...await dueInCompany(sb, companyId, sos.filter((s) => s.company_id === companyId), today));
  }
  due.sort((a, b) => a.day.localeCompare(b.day) || a.order.doc_no.localeCompare(b.order.doc_no));

  let delivered = 0;
  for (const { order: so } of due.slice(0, limit.orders)) {
    if (Date.now() >= limit.stopAt) break;
    try {
      const gen = await advanceSoGeneration(sb, so.doc_no, { status: 'DELIVERED' }, { status: 'SHIPPED' });
      if (!gen.applied) continue;
      await sb.from('mfg_so_status_changes').insert({
        company_id: so.company_id,
        doc_no: so.doc_no, from_status: 'SHIPPED', to_status: 'DELIVERED',
        changed_by: actorId ?? null,
        notes: 'Auto: delivery done — its delivery date passed and a driver is assigned',
      });
      await recordSoAudit(sb, {
        docNo: so.doc_no, action: 'UPDATE_STATUS', actorId: actorId ?? null,
        actorName: actorId ? null : DELIVER_DUE_ACTOR,
        fieldChanges: [{ field: 'status', from: 'SHIPPED', to: 'DELIVERED' }],
        statusSnapshot: 'DELIVERED', source: 'automation',
        note: 'Auto: local delivery done (delivery date passed + driver)',
      });
      // The final invoice at delivery (docs/bugs/0830) now fires HERE — at the
      // real delivery — not at ship-out. Gated + best-effort inside.
      await autoFinalInvoiceBestEffort(sb, { docNo: so.doc_no, companyId: so.company_id, actorId: actorId ?? null });
      delivered++;
    } catch (e) {
      // eslint-disable-next-line no-console -- one order's failure must not stop the rest, and must not vanish either
      console.error('[deliver-due] not delivered:', so.doc_no, e instanceof Error ? e.message : e);
    }
  }
  return { scanned: sos.length, delivered, skipped: sos.length - delivered };
}
