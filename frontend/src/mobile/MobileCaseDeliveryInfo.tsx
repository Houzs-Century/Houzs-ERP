import { formatDate } from "../lib/utils";
import { serviceTripsOf, type ServiceTripStatus } from "../vendor/scm/lib/assr/service-trips";
import { cellEllipsis } from "./assr-case-fields";

const INK = "#11140f";
const INK_SEC = "#4a5046";
const GREY = "#9aa093";
const DIM = "#e3e6e0";
const FIELD_BG = "var(--hz-dk-surface-2, #f4f6f3)";

const STATUS_STYLE: Record<ServiceTripStatus, { background: string; color: string }> = {
  completed: { background: "#dcf3e4", color: "#17603a" },
  scheduled: { background: "var(--hz-c-primary-soft)", color: "#0c3f39" },
  cancelled: { background: "#eceee9", color: "#7b8175" },
  pending: { background: "#fbefd2", color: "#8a5a0a" },
};

function Cell({ label, value, wide }: { label: string; value: string | null; wide?: boolean }) {
  return (
    <div style={{ minWidth: 0, gridColumn: wide ? "1 / -1" : undefined }}>
      <div className="money" style={{ fontSize: 8.5, letterSpacing: ".1em", textTransform: "uppercase", color: GREY, fontWeight: 600 }}>{label}</div>
      <div style={{ fontSize: 12.5, fontWeight: 600, color: INK, marginTop: 2, ...cellEllipsis }}>{value || "—"}</div>
    </div>
  );
}

/** Mobile twin of components/assr/CaseDeliveryInfo.tsx: the body of the
 *  "Delivery information" block, one card per arranged trip. */
export function MobileCaseDeliveryInfo({ c }: { c: Record<string, unknown> }) {
  const trips = serviceTripsOf(c, formatDate);
  if (trips.length === 0) return <div style={{ fontSize: 12, color: GREY }}>No trip arranged yet.</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {trips.map((t) => (
        <div key={t.key} data-testid="case-delivery-trip" style={{ background: FIELD_BG, border: `1px solid ${DIM}`, borderRadius: 9, padding: "9px 10px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: INK, ...cellEllipsis }}>{t.title}</div>
            <span style={{ flex: "none", borderRadius: 999, padding: "2px 9px", fontSize: 10.5, fontWeight: 700, textDecoration: t.status === "cancelled" ? "line-through" : undefined, ...STATUS_STYLE[t.status] }}>{t.statusLabel}</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px 10px", marginTop: 8 }}>
            <Cell label="Date" value={t.date ? [formatDate(t.date), t.timeRange].filter(Boolean).join(" · ") : null} />
            <Cell label="Trip No" value={t.tripNo} />
            <Cell label="Driver / PIC" value={t.driver} />
            <Cell label="Lorry" value={t.lorry} />
            <Cell label="Helpers" value={t.helpers.join(", ") || null} wide />
          </div>
          {t.history.length > 0 && (
            <ul style={{ listStyle: "disc", margin: "8px 0 0", padding: "7px 0 0 16px", borderTop: `1px solid ${DIM}`, fontSize: 11.5, color: INK_SEC, lineHeight: 1.5 }}>
              {t.history.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
