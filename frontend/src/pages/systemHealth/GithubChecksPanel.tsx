import { ShieldCheck } from "lucide-react";
import { ListSkeleton } from "../../components/Skeleton";
import { useQuery } from "../../hooks/useQuery";
import { api } from "../../api/client";
import { cn, relativeTime } from "../../lib/utils";
import { StatusPill, type Verdict } from "./JobsPanel";

const TH = "px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-brand text-ink-muted";
const TD = "px-2 py-1.5 text-[12px] text-ink";

type CheckRow = {
  file: string;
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
  const bad = rows.some((r) => r.verdict !== "ok");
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
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-border">
              <tr>
                <th className={TH}>Check</th>
                <th className={TH}>Status</th>
                <th className={TH}>Last good run</th>
                <th className={TH}>Last run</th>
                <th className={TH}>Details</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.file} className="border-b border-border/60 last:border-0">
                  <td className={TD}>{r.label}</td>
                  <td className={TD}>
                    {r.measured ? (
                      <StatusPill verdict={r.verdict} title={r.reason} />
                    ) : (
                      <span className="inline-block rounded-full border border-border bg-surface px-2 py-0.5 text-[10.5px] font-semibold text-ink-muted">
                        Not measured
                      </span>
                    )}
                  </td>
                  <td className={cn(TD, "text-ink-muted")} title={r.last_good_at ?? undefined}>
                    {r.last_good_at ? relativeTime(r.last_good_at) : "None on record"}
                  </td>
                  <td className={cn(TD, "text-ink-muted")} title={r.last_run_at ?? undefined}>
                    {r.last_run_at ? relativeTime(r.last_run_at) : "—"}
                  </td>
                  <td className={cn(TD, "text-ink-muted")}>{r.measured ? r.reason : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
