// ----------------------------------------------------------------------------
// assr-pickup-tracking — the Pickup / Return step's own tracking fields
// (HC-0129): pickup status, actual pickup date, pickup PIC, item location.
// The scheduled (ETA) date is the existing customer_pickup_at. PIC and item
// location are typed by hand; older rows still hold the
// location codes customer / warehouse / supplier, labelled below.
//
// Byte-identical at backend/src/scm/shared/assr-pickup-tracking.ts and
// frontend/src/vendor/scm/lib/assr-pickup-tracking.ts (the frontend canonical
// test fails on any difference). No imports, for the same reason.
// ----------------------------------------------------------------------------

export const PICKUP_STATUS_OPTIONS = ["pending", "scheduled", "completed"] as const;
export const PICKUP_TEXT_MAX = 120;

const LABELS: Record<string, string> = {
  pending: "Pending", scheduled: "Scheduled", completed: "Completed",
  customer: "Customer", warehouse: "Warehouse", supplier: "Supplier",
};
export const pickupTrackingLabel = (v: string): string => LABELS[v] ?? v;
/** Select options with a blank "not set" first, for screens whose select has none of its own. */
export const pickupTrackingOptions = (list: readonly string[]): { value: string; label: string }[] =>
  [{ value: "", label: "—" }, ...list.map((v) => ({ value: v, label: pickupTrackingLabel(v) }))];

/** Why a PATCH body's tracking fields are refused, or null when they are fine. Absent and null pass.
 *  `today` is the MYT YYYY-MM-DD: an actual pickup cannot be later than today, since a
 *  planned date typed there showed the pickup Delivered on Delivery Planning before the trip
 *  (owner 2026-12-08). An empty `today` skips that check. */
export function pickupTrackingError(body: Record<string, unknown>, today: string): string | null {
  const has = (k: string) => body[k] !== undefined && body[k] !== null;
  if (has("pickup_status") && !(PICKUP_STATUS_OPTIONS as readonly unknown[]).includes(body.pickup_status))
    return `pickup_status must be one of ${PICKUP_STATUS_OPTIONS.join(", ")}`;
  if (has("actual_pickup_at") && !(typeof body.actual_pickup_at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.actual_pickup_at)))
    return "actual_pickup_at must be a YYYY-MM-DD date";
  if (has("actual_pickup_at") && today !== "" && String(body.actual_pickup_at) > today)
    return "Actual pickup date cannot be later than today. Put the planned date in Scheduled Pickup.";
  for (const field of ["pickup_pic", "item_location"]) {
    const value = body[field];
    if (has(field) && !(typeof value === "string" && value.length <= PICKUP_TEXT_MAX))
      return `${field} must be text of at most ${PICKUP_TEXT_MAX} characters`;
  }
  return null;
}
