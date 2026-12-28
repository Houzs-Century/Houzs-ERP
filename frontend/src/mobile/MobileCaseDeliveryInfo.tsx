import { formatDate, formatDateTime } from "../lib/utils";
import { crewLine, serviceTripsOf, type ServiceTripStatus } from "../vendor/scm/lib/assr/service-trips";
import { PodPhotoThumb } from "../components/assr/PodPhotoThumb";
import { useNotify } from "../vendor/scm/components/NotifyDialog";
import { cellEllipsis } from "./assr-case-fields";

const INK = "var(--hz-dk-ink, #11140f)";
const INK_SEC = "var(--hz-dk-ink-secondary, #4a5046)";
const GREY = "var(--hz-dk-ink-soft, #9aa093)";
const DIM = "var(--hz-dk-border, #e3e6e0)";
const FIELD_BG = "var(--hz-dk-surface-2, #f4f6f3)";

const STATUS_STYLE: Record<ServiceTripStatus, { background: string; color: string }> = {
  completed: { background: "var(--hz-dk-synced-bg, #dcf3e4)", color: "var(--hz-dk-synced, #17603a)" },
  scheduled: { background: "var(--hz-c-primary-soft)", color: "var(--hz-dk-primary-ink, #0c3f39)" },
  cancelled: { background: "var(--hz-dk-surface-dim, #eceee9)", color: "var(--hz-dk-ink-muted, #7b8175)" },
  pending: { background: "var(--hz-dk-warning-bg, #fbefd2)", color: "var(--hz-dk-warning-text, #8a5a0a)" },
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
  const notify = useNotify();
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
            <Cell label="Driver / PIC" value={crewLine(t.driver, t.driverPhone)} wide />
            <Cell label="Helper 1" value={crewLine(t.helper1, t.helper1Phone)} wide />
            <Cell label="Helper 2" value={crewLine(t.helper2, t.helper2Phone)} wide />
            <Cell label="Lorry" value={t.lorry} wide />
          </div>
          <div data-testid="case-delivery-pod" style={{ marginTop: 8, paddingTop: 7, borderTop: `1px solid ${DIM}` }}>
            <div className="money" style={{ fontSize: 8.5, letterSpacing: ".1em", textTransform: "uppercase", color: GREY, fontWeight: 600 }}>POD</div>
            {t.pod ? (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px 10px", marginTop: 6 }}>
                  <Cell label="On the way" value={t.pod.departedAt ? formatDateTime(t.pod.departedAt) : null} />
                  <Cell label="Arrived" value={t.pod.arrivedAt ? formatDateTime(t.pod.arrivedAt) : null} />
                  <Cell label="Completed" value={t.pod.completedAt ? formatDateTime(t.pod.completedAt) : null} wide />
                </div>
                {t.pod.notes && <div style={{ marginTop: 6, fontSize: 11.5, color: INK_SEC, whiteSpace: "pre-wrap" }}>{t.pod.notes}</div>}
                {t.pod.photoKeys.length > 0 ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
                    {t.pod.photoKeys.map((k) => (
                      <PodPhotoThumb key={k} photoKey={k} size={60} onError={(m) => void notify({ title: "Couldn't open photo", body: m, tone: "error" })} />
                    ))}
                  </div>
                ) : (
                  <div style={{ marginTop: 6, fontSize: 11.5, color: GREY }}>No POD photo yet.</div>
                )}
              </>
            ) : (
              <div style={{ marginTop: 4, fontSize: 11.5, color: GREY }}>No POD yet.</div>
            )}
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
