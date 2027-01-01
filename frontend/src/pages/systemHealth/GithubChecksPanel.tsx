import { ShieldCheck } from "lucide-react";
import { ListSkeleton } from "../../components/Skeleton";
import { useQuery } from "../../hooks/useQuery";
import { api } from "../../api/client";
import { cn, relativeTime } from "../../lib/utils";
import { StatusPill, type Verdict } from "./JobsPanel";

type CheckRow = {
  key: string;
  label: string;
  last_run_at: string | null;
  last_good_at: string | null;
  measured: boolean;
  verdict: Verdict;
  reason: string;
};
type Payload = { ok: boolean; error?: string; read_at: string | null; data: CheckRow[] };

export function GithubChecksPanel() {
  const q = useQuery<Payload>("/api/admin/health/github-checks", () => api.get("/api/admin/health/github-checks"));
  const rows = q.data?.data ?? [];
  const bad = rows.some((r) => r.measured && (r.verdict === "warning" || r.verdict === "critical"));
  return (
    <div className="rounded-lg border border-border bg-surface px-5 py-5 shadow-stone">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
          <ShieldCheck size={13} className={bad ? "text-err" : "text-accent"} />
          Backup and daily checks
        </div>
        {q.data?.ok && (
          <span className="text-[10.5px] text-ink-muted">
            {q.data.read_at ? `Read ${relativeTime(q.data.read_at)}` : "Not measured yet"}
          </span>
        )}
      </div>

      {q.loading && !q.data ? (
        <ListSkeleton rows={3} />
      ) : q.error || (q.data && !q.data.ok) ? (
        <div className="py-4 text-center text-[12px] text-ink-muted">
          Could not load the checks{q.data?.error ? `: ${q.data.error}` : q.error ? `: ${q.error}` : ""}.
        </div>
      ) : (
        <div className="divide-y divide-border/60">
          {rows.map((r) => (
            <div key={r.key} className="py-2.5 first:pt-0 last:pb-0">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 text-[12.5px] font-semibold text-ink">{r.label}</div>
                {r.measured || (r.verdict === "off" && r.reason.startsWith("Not set up")) ? (
                  <StatusPill verdict={r.verdict} />
                ) : (
                  <span className="inline-block shrink-0 whitespace-nowrap rounded-full border border-border bg-surface px-2 py-0.5 text-[10.5px] font-semibold text-ink-muted">
                    Not measured
                  </span>
                )}
              </div>
              {r.verdict !== "ok" && !["Not measured", "Not set up"].includes(r.reason) && (
                <div className="text-[11.5px] text-ink-secondary">{r.reason}</div>
              )}
              {r.verdict !== "off" && (
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-ink-muted">
                  <span title={r.last_good_at ?? undefined}>
                    {r.last_good_at ? `Last good ${relativeTime(r.last_good_at)}` : "No good run on record"}
                  </span>
                  {r.verdict !== "ok" && r.last_run_at && <span title={r.last_run_at}>Last run {relativeTime(r.last_run_at)}</span>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
