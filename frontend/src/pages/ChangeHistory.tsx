import { useSearchParams } from "react-router-dom";
import { RefreshCw, ShieldAlert } from "lucide-react";
import { PageHeader } from "../components/Layout";
import { Button } from "../components/Button";
import { DashboardBreakdown } from "../components/Dashboard";
import { ListSkeleton } from "../components/Skeleton";
import { DataTable, type Column } from "../components/DataTable";
import { useQuery } from "../hooks/useQuery";
import { api } from "../api/client";
import { cn, relativeTime } from "../lib/utils";

type ChangeRow = {
  id: number | string;
  created_at: string;
  actor_id: number | string | null;
  actor_email: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  summary: string | null;
};
type ChangeFeed = {
  success: boolean;
  own_only?: boolean;
  error?: string;
  data: ChangeRow[];
  summary: { byAction: Array<{ action: string; n: number }>; byResource: Array<{ resource: string; n: number }> };
};

const RANGES = [["24h", "24 hours"], ["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"]] as const;
const MOST = 100;

const who = (r: ChangeRow) => r.actor_email || (r.actor_id ? `#${r.actor_id}` : "The system");
const what = (r: ChangeRow) => r.summary || [r.entity_type, r.entity_id].filter(Boolean).join(" ");

const COLUMNS: Column<ChangeRow>[] = [
  { key: "when", label: "When", getValue: (r) => r.created_at, render: (r) => <span className="text-ink-muted" title={r.created_at}>{relativeTime(r.created_at)}</span> },
  { key: "who", label: "Who", getValue: who, render: who },
  { key: "action", label: "Action", getValue: (r) => r.action, render: (r) => r.action },
  { key: "what", label: "What", getValue: what, render: (r) => what(r) || "-" },
];

export function ChangeHistory() {
  const [params, setParams] = useSearchParams();
  const asked = params.get("range");
  const [range, rangeLabel] = RANGES.find(([key]) => key === asked) ?? RANGES[0];
  const sensitiveOnly = params.get("sensitive") === "1";
  const set = (key: string, value: string | null) =>
    setParams((old) => {
      const next = new URLSearchParams(old);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    }, { replace: true });

  const path = `/api/admin/health/audit-feed?range=${range}${sensitiveOnly ? "&sensitive=1" : ""}`;
  const feed = useQuery<ChangeFeed>("/api/admin/health/audit-feed?range=::", () => api.get(path), [range, sensitiveOnly]);
  const rows = feed.data?.data ?? [];
  const failed = feed.error || (feed.data && !feed.data.success);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="IT"
        title="Change History"
        description="Who changed accounts, rights, settings and orders."
        actions={<Button variant="secondary" icon={<RefreshCw size={14} />} onClick={feed.reload}>Refresh</Button>}
      />
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex flex-wrap rounded-md border border-border bg-surface p-0.5" role="group" aria-label="Period">
          {RANGES.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={range === key}
              onClick={() => set("range", key)}
              className={cn("min-h-[36px] rounded px-3 text-[12px] font-semibold transition-colors", range === key ? "bg-accent text-white" : "text-ink-secondary hover:text-accent")}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-pressed={sensitiveOnly}
          onClick={() => set("sensitive", sensitiveOnly ? null : "1")}
          className={cn(
            "inline-flex min-h-[36px] items-center gap-1.5 rounded-md border px-3 text-[12px] font-semibold transition-colors",
            sensitiveOnly ? "border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300" : "border-border bg-surface text-ink-secondary hover:border-accent/40 hover:text-accent",
          )}
        >
          <ShieldAlert size={14} /> Accounts, rights and money only
        </button>
      </div>

      {feed.data?.own_only && <p className="text-[13px] text-ink-secondary">Only the changes you made yourself are listed.</p>}

      {failed ? (
        <div className="rounded-lg border border-border bg-surface px-5 py-8 text-center text-[13px] text-ink-secondary">The list could not be read. Press Refresh to try again.</div>
      ) : feed.loading && rows.length === 0 ? (
        <ListSkeleton rows={6} />
      ) : rows.length === 0 ? (
        <div className="rounded-lg border border-border bg-surface px-5 py-8 text-center text-[13px] text-ink-secondary">No change in the last {rangeLabel}.</div>
      ) : (
        <>
          {(feed.data?.summary.byAction.length ?? 0) > 0 && (
            <div className="hidden gap-3 md:grid md:grid-cols-2">
              <DashboardBreakdown title="By action" items={(feed.data?.summary.byAction ?? []).map((a) => ({ label: a.action, count: a.n }))} />
              <DashboardBreakdown title="By type of record" items={(feed.data?.summary.byResource ?? []).map((a) => ({ label: a.resource, count: a.n }))} />
            </div>
          )}
          {rows.length >= MOST && <p className="text-[13px] text-ink-secondary">The newest {MOST} are listed.</p>}
          <DataTable<ChangeRow> tableId="system-health-audit" exportName="change-history" exportXlsx columns={COLUMNS} rows={rows} getRowKey={(r) => r.id} />
        </>
      )}
    </div>
  );
}
