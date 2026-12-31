// Plain .mjs mirror of the MRP queue key for the audit scripts, which cannot
// import TypeScript: stockClaimKey (src/scm/shared/effective-delivery.ts) and
// contactedClaimKey / contactStatusOf / customerMessaged / queueDateOf (src/scm/lib/contacted-orders.ts).
// tests/mrpClaimKeyMirror.test.ts pins it to the engine, case by case.
//
// Who claims stock first, both companies (owner 2026-12-04 .. 2026-12-17):
//   0  a line on a DRAFT delivery order
//   1  an order whose queue date (Delivery Date, else Sales Exemption, else
//      customer date) is inside the 5-day window, by that date; since owner
//      2026-12-22 an unconfirmed date enters the window too
//   1/2 a messaged order outside the window ranks at its date minus 5 days
//   2  every other order by that same queue date
// ties go to the earlier processing date. Null = no date and no draft DO.

export const DELIVERY_DATE_JUMP_DAYS = 5;

const NOT_YET_CONTACTED = new Set(["To Send Delivery Date", "Not Sent (D)", "Not Sent (A)", "Invalid Data"]);

function dayOf(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = (v ?? "").toString().trim();
  return s.length >= 10 ? s.slice(0, 10) : null;
}

function minusDays(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
}

/** Today in Malaysia plus `days`, as YYYY-MM-DD (the engine's todayMyt). */
export function todayMytPlus(days, now = new Date()) {
  return new Date(now.getTime() + 8 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
}

export function stockClaimKey(o, jumpUntil, onDraftDo) {
  const delivery = dayOf(o.amended_delivery_date);
  const exemption = dayOf(o.sales_exemption_expiry) ?? dayOf(o.customer_delivery_date);
  const processing = dayOf(o.processing_date) ?? "9999-12-31";
  const queueDate = delivery ?? exemption;
  /* Same day: a confirmed Delivery Date goes before an unconfirmed one
     (owner 2026-12-22), then the earlier processing date. */
  const unconfirmed = delivery === null ? 1 : 0;
  if (onDraftDo) return `0|${queueDate ?? "9999-12-31"}|${unconfirmed}|${processing}`;
  if (queueDate === null) return null;
  return `${queueDate <= jumpUntil ? 1 : 2}|${queueDate}|${unconfirmed}|${processing}`;
}

export function contactStatusOf(o) {
  return o?.postage_converted_at ? "Converted to postage" : o?.delivery_message_status ?? null;
}

export function customerMessaged(companyId, deliveryMessageStatus, postageOn) {
  if (companyId == null) return false;
  const s = (deliveryMessageStatus ?? "").trim();
  if (postageOn && s === "To Send Postage") return false;
  return s !== "" && !NOT_YET_CONTACTED.has(s);
}

/** The engine's postageIsOn (src/scm/lib/postage-switch.ts). */
export async function readPostageOn(sql) {
  const [row] = await sql`SELECT value FROM scm.app_config WHERE key = 'scm.postage_by_spx'`;
  return row ? JSON.parse(row.value).on === true : false;
}

export function queueDateOf(o) {
  if (!o) return null;
  return dayOf(o.amended_delivery_date) ?? dayOf(o.sales_exemption_expiry) ?? dayOf(o.customer_delivery_date);
}

export function contactedHoldsStock(companyId, deliveryMessageStatus, queueDate, jumpUntil, postageOn) {
  if (!customerMessaged(companyId, deliveryMessageStatus, postageOn)) return false;
  return queueDate !== null && queueDate <= jumpUntil;
}

export function contactedClaimKey(companyId, o, jumpUntil, onDraftDo, postageOn) {
  const base = stockClaimKey(o, jumpUntil, onDraftDo);
  if (onDraftDo || !customerMessaged(companyId, contactStatusOf(o), postageOn)) return base;
  const d = queueDateOf(o);
  if (d === null || d <= jumpUntil) return base;
  const from = minusDays(d, DELIVERY_DATE_JUMP_DAYS);
  return `${from <= jumpUntil ? 1 : 2}|${from}|0|0000-00-00`;
}
