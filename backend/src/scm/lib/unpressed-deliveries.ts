// ----------------------------------------------------------------------------
// unpressed-deliveries — deliveries whose day has passed with nobody pressing
// Delivered (owner 2027-01-02: 「加一张「过了送货日还没按 Delivered」的名单」).
//
// An order is invoiced once its deliveries are marked Delivered with a photo
// (delivery-invoice-flow.ts). One nobody pressed still shows under "Delivered"
// on Delivery Planning, because the daily sweep moves its order there when the
// day passes, so no other screen says that its invoice is missing.
//
// Listed: the company's deliveries that left and are not marked arrived, due on
// or after the day the flow started and before today. Left out: East Malaysia
// and Singapore (their dates are ship-out dates), a delivery with an open
// Problem (Operation decides that one on the same page), and one with nothing
// left to invoice.
// ----------------------------------------------------------------------------

import { DO_SHIPPED_STATES, doHasArrived } from '../shared/do-shipped-states';
import { dueDayOf, type DueDates } from './delivered-on';
import { isLocalDeliveryGeography } from './delivery-arrival';
import { doLineRemaining } from './do-line-remaining';
import { FRESH_READ } from './pgrest-sql';

/** The request's `env.DB`, as far as this read uses it. */
export type UnpressedDb = { prepare(sql: string): { bind(...args: unknown[]): { all<T>(): Promise<{ results?: T[] }> } } };

export type UnpressedRow = DueDates & {
  id: string; do_number: string | null; so_doc_no: string | null; debtor_name: string | null; status: string;
  local_total_sen: number | null; customer_state: string | null; customer_country: string | null; salesperson_id: string | null;
  driver: string | null; plate: string | null; own_lorry: boolean | null; transporter: string | null;
};

export type UnpressedDelivery = {
  doId: string; doNumber: string | null; soDocNo: string | null; customer: string | null; status: string; dueDay: string;
  amountSen: number; driver: string | null; lorryPlate: string | null; transporter: string | null; ownLorry: boolean;
};

const ON_THE_WAY = DO_SHIPPED_STATES.filter((s) => !doHasArrived(s)).map((s) => `'${s}'`).join(', ');

/** Every delivery that may be on the list ($1 company, $2 the flow's start day):
 *  the due day itself is decided in overdue(). The fleet tables are shared by
 *  the companies, so lorry, driver and transporter are read by id. */
export const UNPRESSED_DELIVERIES_SQL = `
SELECT o.id::text AS id, o.do_number, o.so_doc_no, o.debtor_name, o.status::text AS status, o.local_total_sen,
       o.do_date::text AS do_date, o.customer_delivery_date::text AS customer_delivery_date,
       o.amended_delivery_date::text AS amended_delivery_date, so.amended_delivery_date::text AS so_amended_delivery_date,
       o.customer_state, o.customer_country, o.salesperson_id::text AS salesperson_id,
       coalesce(nullif(trim(cr.driver_1_name), ''), nullif(trim(o.driver_name), ''), d.name) AS driver,
       coalesce(l.plate, nullif(trim(cr.lorry_plate), '')) AS plate,
       l.is_internal AS own_lorry, coalesce(lt.name, dt.name) AS transporter
  FROM scm.delivery_orders o
  LEFT JOIN scm.mfg_sales_orders so ON so.doc_no = o.so_doc_no AND so.company_id = o.company_id
  LEFT JOIN scm.delivery_order_crew cr ON cr.do_id = o.id
  LEFT JOIN scm.lorries l ON l.id = cr.lorry_id
  LEFT JOIN scm.threepl_companies lt ON lt.id = l.threepl_company_id
  LEFT JOIN scm.drivers d ON d.id = coalesce(cr.driver_1_id, o.driver_id)
  LEFT JOIN scm.threepl_companies dt ON dt.id = d.threepl_company_id
 WHERE ${FRESH_READ} AND o.company_id = $1::text::bigint AND o.status::text IN (${ON_THE_WAY})
   AND (o.do_date >= $2::text::date OR o.customer_delivery_date >= $2::text::date
        OR o.amended_delivery_date >= $2::text::date OR so.amended_delivery_date >= $2::text::date)
   AND NOT EXISTS (SELECT 1 FROM scm.delivery_issues i
                    WHERE i.delivery_order_id = o.id AND i.holds_invoice AND i.resolution IS NULL)`;

/** The rows whose day has passed, oldest first. `salespersonIds` narrows a
 *  salesperson to their own deliveries; null = everyone's. */
export function overdue(
  rows: readonly UnpressedRow[], p: { from: string; today: string; salespersonIds: readonly string[] | null },
): UnpressedDelivery[] {
  const out: UnpressedDelivery[] = [];
  for (const r of rows) {
    const dueDay = dueDayOf(r);
    if (dueDay === null || dueDay < p.from || dueDay >= p.today) continue;
    if (!isLocalDeliveryGeography(r.customer_state, r.customer_country)) continue;
    if (p.salespersonIds && !p.salespersonIds.includes(r.salesperson_id ?? '')) continue;
    out.push({
      doId: r.id, doNumber: r.do_number, soDocNo: r.so_doc_no, customer: r.debtor_name, status: r.status, dueDay,
      amountSen: Number(r.local_total_sen ?? 0), driver: r.driver, lorryPlate: r.plate, transporter: r.transporter, ownLorry: r.own_lorry === true,
    });
  }
  return out.sort((a, b) => a.dueDay.localeCompare(b.dueDay) || (a.doNumber ?? '').localeCompare(b.doNumber ?? ''));
}

/** One company's list for the flow that started on `from`. */
export async function loadUnpressedDeliveries(
  db: UnpressedDb,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose scm client, like its caller
  sb: any,
  p: { companyId: number; from: string; today: string; salespersonIds: readonly string[] | null },
): Promise<{ ok: true; rows: UnpressedDelivery[] } | { ok: false; reason: string }> {
  if (p.from >= p.today) return { ok: true, rows: [] };
  let read: UnpressedRow[];
  try {
    read = (await db.prepare(UNPRESSED_DELIVERIES_SQL).bind(String(p.companyId), p.from).all<UnpressedRow>()).results ?? [];
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
  const rows = overdue(read, p);
  const left = await doLineRemaining(sb, rows.map((r) => r.doId), 'invoiceable');
  if (!left.ok) return left;
  const open = new Set([...left.lines.values()].filter((l) => l.remaining > 0).map((l) => l.deliveryOrderId));
  return { ok: true, rows: rows.filter((r) => open.has(r.doId)) };
}
