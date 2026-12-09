import { Truck } from "lucide-react";
import { PanelSection } from "../Panel";
import { formatDate } from "../../lib/utils";
import { serviceTripsOf, type ServiceTripStatus } from "../../vendor/scm/lib/assr/service-trips";

const STATUS_CLASS: Record<ServiceTripStatus, string> = {
  completed: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  scheduled: "bg-primary-soft text-primary-ink",
  cancelled: "bg-bg text-ink-muted line-through",
  pending: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
};

function Cell({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="min-w-0">
      <div className="font-mono text-[9px] font-semibold uppercase tracking-wider text-ink-muted">{label}</div>
      <div className="mt-0.5 truncate text-[13px] font-semibold text-ink" title={value || undefined}>{value || "—"}</div>
    </div>
  );
}

/** Desktop "Delivery Information" on the case detail: every arranged inspection /
 *  pickup / delivery trip with its driver, helpers and lorry. Mobile twin:
 *  mobile/MobileCaseDeliveryInfo.tsx, same reader. */
export function CaseDeliveryInfo({ c }: { c: object }) {
  const trips = serviceTripsOf(c as Record<string, unknown>, formatDate);
  return (
    <PanelSection title="Delivery Information" icon={<Truck size={13} />}>
      {trips.length === 0 ? (
        <div className="text-[12px] text-ink-muted">No trip arranged yet.</div>
      ) : (
        trips.map((t) => (
          <div key={t.key} data-testid="case-delivery-trip" className="rounded-md border border-border-subtle bg-bg/60 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="truncate text-[13px] font-bold text-ink">{t.title}</div>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${STATUS_CLASS[t.status]}`}>{t.statusLabel}</span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
              <Cell label="Date" value={t.date ? [formatDate(t.date), t.timeRange].filter(Boolean).join(" · ") : null} />
              <Cell label="Trip No" value={t.tripNo} />
              <Cell label="Driver / Person in charge" value={t.driver} />
              <Cell label="Lorry" value={t.lorry} />
              <div className="col-span-2">
                <Cell label="Helpers" value={t.helpers.join(", ") || null} />
              </div>
            </div>
            {t.history.length > 0 && (
              <ul className="mt-2 list-disc space-y-0.5 border-t border-border-subtle pl-4 pt-2 text-[12px] text-ink-secondary">
                {t.history.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </div>
        ))
      )}
    </PanelSection>
  );
}
