import { Timer } from "lucide-react";
import { ListSkeleton } from "../../components/Skeleton";
import { useQuery } from "../../hooks/useQuery";
import { api } from "../../api/client";
import { cn, relativeTime } from "../../lib/utils";

export type Verdict = "ok" | "warning" | "critical" | "off";

type JobRow = {
  job: string;
  cadence_min: number | null;
  last_start: string | null;
  last_status: "running" | "ok" | "error" | null;
  last_error: string | null;
  duration_ms: number | null;
  runs_24h: number;
  failures_24h: number;
  verdict: Verdict;
  reason: string;
};
type JobsPayload = { ok: boolean; data: JobRow[]; error?: string };

const PILL: Record<Verdict, { label: string; cls: string }> = {
  ok: { label: "OK", cls: "border-synced/40 bg-synced/10 text-synced" },
  warning: { label: "Warning", cls: "border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300" },
  critical: { label: "Critical", cls: "border-err/40 bg-err/10 text-err" },
  off: { label: "Not set up", cls: "border-border bg-surface text-ink-muted" },
};

export function StatusPill({ verdict, title }: { verdict: Verdict; title?: string }) {
  const p = PILL[verdict];
  return (
    <span
      className={cn("inline-block shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-semibold", p.cls)}
      title={title || undefined}
    >
      {p.label}
    </span>
  );
}

function plainName(job: string): string {
  const words = job.replace(/[-_:]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

export function JobsPanel() {
  const q = useQuery<JobsPayload>("/api/admin/health/jobs", () => api.get("/api/admin/health/jobs"));
  const rows = q.data?.data ?? [];
  const bad = rows.filter((r) => r.verdict !== "ok").length;
  return (
    <div className="rounded-lg border border-border bg-surface px-5 py-5 shadow-stone">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
          <Timer size={13} className={bad > 0 ? "text-err" : "text-accent"} />
          Background jobs
        </div>
        {q.data?.ok && (
          <span className="text-[10.5px] text-ink-muted">
            {rows.length} jobs, {bad === 0 ? "all fine" : `${bad} to look at`}
          </span>
        )}
      </div>

      {q.loading && !q.data ? (
        <ListSkeleton rows={3} />
      ) : q.error || (q.data && !q.data.ok) ? (
        <div className="py-4 text-center text-[12px] text-ink-muted">
          Could not load background jobs{q.data?.error ? `: ${q.data.error}` : q.error ? `: ${q.error}` : ""}.
        </div>
      ) : (
        <div className="divide-y divide-border/60">
          {[...rows.filter((r) => r.verdict !== "ok"), ...rows.filter((r) => r.verdict === "ok")].map((r) => (
            <div key={r.job} className="py-2 first:pt-0 last:pb-0">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 break-words text-[12.5px] font-semibold text-ink" title={r.job}>{plainName(r.job)}</div>
                <StatusPill verdict={r.verdict} title={r.reason} />
              </div>
              {r.reason && <div className="break-words text-[11.5px] text-ink-secondary">{r.reason}</div>}
              {r.last_error && <div className="line-clamp-2 break-words text-[11.5px] text-ink-muted" title={r.last_error}>{r.last_error}</div>}
              <div className="mt-0.5 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-ink-muted">
                <span title={r.last_start ?? undefined}>Last run: {r.last_start ? relativeTime(r.last_start) : "none on record"}</span>
                {r.duration_ms != null && <span>Took {fmtMs(r.duration_ms)}</span>}
                <span className={cn(r.failures_24h > 0 && "font-semibold text-ink")}>
                  Failed in 24 h: {r.failures_24h} of {r.runs_24h}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
