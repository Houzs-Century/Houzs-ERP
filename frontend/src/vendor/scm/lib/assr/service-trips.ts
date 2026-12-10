export type ServiceTripStatus = "completed" | "cancelled" | "scheduled" | "pending";

export interface ServiceTripView {
  key: string;
  title: string;
  status: ServiceTripStatus;
  statusLabel: string;
  date: string | null;
  timeRange: string | null;
  tripNo: string | null;
  driver: string | null;
  helpers: string[];
  lorry: string | null;
  history: string[];
}

const LEG_LABEL: Record<string, string> = { inspection: "Inspection", customer_pickup: "Pickup", delivery: "Delivery" };

export const SERVICE_TRIP_STATUS_LABEL: Record<ServiceTripStatus, string> = {
  completed: "Completed",
  cancelled: "Cancelled",
  scheduled: "Scheduled",
  pending: "Pending date",
};

const camel = (k: string) => k.replace(/_([a-z0-9])/g, (_m, ch: string) => ch.toUpperCase());

const text = (o: Record<string, unknown>, key: string): string | null => {
  const v = o[key] ?? o[camel(key)];
  const s = v == null ? "" : String(v).trim();
  return s || null;
};

const isStatus = (v: string | null): v is ServiceTripStatus => v != null && v in SERVICE_TRIP_STATUS_LABEL;

/** The arranged inspection / pickup / delivery trips of a service case with
 *  their crew, read from the detail route's `service_trips`. One reader for
 *  desktop and mobile. `formatDay` prints a YYYY-MM-DD the way the caller's
 *  surface prints dates. */
export function serviceTripsOf(c: Record<string, unknown> | null | undefined, formatDay: (day: string) => string): ServiceTripView[] {
  const raw = c?.service_trips ?? c?.serviceTrips;
  if (!Array.isArray(raw)) return [];
  return raw.filter((t): t is Record<string, unknown> => !!t && typeof t === "object").map((t) => {
    const legType = text(t, "leg_type") ?? "";
    const seq = Number(t.seq) || 1;
    const leg = LEG_LABEL[legType] ?? legType;
    const title = seq > 1 ? `${leg} #${seq}` : leg;
    const rawStatus = text(t, "status");
    const status: ServiceTripStatus = isStatus(rawStatus) ? rawStatus : "pending";
    const actual = text(t, "actual_date");
    const cancelled = text(t, "cancelled_at");
    const arranged = text(t, "trip_date") ?? text(t, "sched_date");
    const requested = text(t, "requested_date");
    const driver = text(t, "driver");
    const lorry = text(t, "lorry");
    const helpersRaw = t.helpers;
    const helpers = Array.isArray(helpersRaw) ? helpersRaw.map((h) => String(h ?? "").trim()).filter(Boolean) : [];
    const history: string[] = [];
    if (requested && requested !== arranged) history.push(`${formatDay(requested)} - ${leg} requested.`);
    if (arranged) history.push(`${formatDay(arranged)} - ${leg} scheduled.`);
    if (actual) history.push(`${formatDay(actual)} - ${leg} completed.`);
    else if (cancelled) history.push(`${formatDay(cancelled)} - ${leg} cancelled.`);
    if (driver) history.push(`${leg} handled by: ${[driver, ...helpers].join(", ")}.`);
    return {
      key: `${legType}#${seq}`,
      title,
      status,
      statusLabel: SERVICE_TRIP_STATUS_LABEL[status],
      date: actual ?? arranged ?? requested,
      timeRange: text(t, "time_range"),
      tripNo: text(t, "trip_no"),
      driver,
      helpers,
      lorry,
      history,
    };
  });
}
