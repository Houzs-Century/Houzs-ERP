import { Plug } from "lucide-react";
import { ListSkeleton } from "../../components/Skeleton";
import { useQuery } from "../../hooks/useQuery";
import { api } from "../../api/client";
import { cn, relativeTime } from "../../lib/utils";

export type ServiceStatus = "ok" | "warning" | "critical" | "not_set_up" | "not_tracked_yet" | "unknown";

export type ServiceRow = {
  key: string;
  name: string;
  status: ServiceStatus;
  ok: boolean;
  error?: string;
  note: string | null;
  last_success_at: string | null;
  last_failure_at: string | null;
  last_error: string | null;
  attempts_24h: number | null;
  failures_24h: number | null;
};

type ServicesPayload = { ok: boolean; time: string; services: ServiceRow[] };

const PILL: Record<ServiceStatus, { label: string; cls: string }> = {
  ok: { label: "OK", cls: "border-synced/40 bg-synced/10 text-synced" },
  warning: { label: "Warning", cls: "border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300" },
  critical: { label: "Critical", cls: "border-err/40 bg-err/10 text-err" },
  not_set_up: { label: "Not set up", cls: "border-border bg-surface text-ink-muted" },
  not_tracked_yet: { label: "Not tracked", cls: "border-border bg-surface text-ink-muted" },
  unknown: { label: "Unknown", cls: "border-border bg-surface text-ink-muted" },
};

export function ServicesPanel() {
  const q = useQuery<ServicesPayload>("/api/admin/health/services", () => api.get("/api/admin/health/services"));
  const rows = q.data?.services ?? [];
  const bad = rows.some((r) => r.status === "critical" || !r.ok);

  return (
    <div className="rounded-lg border border-border bg-surface px-5 py-5 shadow-stone">
      <div className="mb-4 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
        <Plug size={13} className={bad ? "text-err" : "text-accent"} />
        Outside services
      </div>

      {q.loading && !q.data ? (
        <ListSkeleton rows={4} />
      ) : q.error ? (
        <div className="py-4 text-center text-[12px] text-ink-muted">Could not load services: {q.error}</div>
      ) : (
        <div className="divide-y divide-border/60">
          {rows.map((r) => {
            const pill = PILL[r.status];
            const tracked = r.status !== "not_set_up" && r.status !== "not_tracked_yet";
            const detail = tracked ? [r.note, r.last_error].filter(Boolean).join(" · ") : r.status === "not_set_up" ? "" : r.note;
            return (
              <div key={r.key} className="py-2.5 first:pt-0 last:pb-0">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 text-[12.5px] font-semibold text-ink">{r.name}</div>
                  <span className={cn("inline-block shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-semibold", pill.cls)}>
                    {pill.label}
                  </span>
                </div>
                {!r.ok ? (
                  <div className="text-[12px] text-err">Could not read: {r.error}</div>
                ) : (
                  <>
                    {detail && <div className="break-words text-[11.5px] text-ink-secondary">{detail}</div>}
                    {tracked && (
                      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-ink-muted">
                        <span title={r.last_success_at ?? undefined}>
                          Last success: {r.last_success_at ? relativeTime(r.last_success_at) : "none on record"}
                        </span>
                        {r.last_failure_at && <span title={r.last_failure_at}>Last failure: {relativeTime(r.last_failure_at)}</span>}
                        {r.failures_24h != null && (
                          <span className={cn(r.failures_24h > 0 && "font-semibold text-ink")}>
                            Failed in 24 h: {r.failures_24h} of {r.attempts_24h ?? 0}
                          </span>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
