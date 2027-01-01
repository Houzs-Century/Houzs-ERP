import { useMemo, useState, type ReactNode } from "react";
import {
  Activity,
  Bug,
  Database,
  Gauge,
  ShieldAlert,
  RefreshCw,
  Users,
  ClipboardCheck,
  HardDrive,
  KeyRound,
  Boxes,
} from "lucide-react";
import { PageHeader } from "../components/Layout";
import { Button } from "../components/Button";
import { DashboardBreakdown } from "../components/Dashboard";
import { ListSkeleton } from "../components/Skeleton";
import { DataTable, type Column } from "../components/DataTable";
import { useQuery, type QueryState } from "../hooks/useQuery";
import { useAuth } from "../auth/AuthContext";
import { api } from "../api/client";
import { cn, relativeTime } from "../lib/utils";
import { JobsPanel } from "./systemHealth/JobsPanel";
import { KeptAnswersPanel } from "./systemHealth/KeptAnswersPanel";
import { QueuesPanel } from "./systemHealth/QueuesPanel";
import { GithubChecksPanel } from "./systemHealth/GithubChecksPanel";
import { ServicesPanel } from "./systemHealth/ServicesPanel";
import { DatabasePanel } from "./systemHealth/DatabasePanel";
import { LoginsPanel } from "./systemHealth/LoginsPanel";
import { HubReportLine } from "./systemHealth/HubReportLine";
import { PerformancePanel } from "./systemHealth/PerformancePanel";


type LivePayload = {
  ok: boolean;
  time: string;
  db: { ok: boolean; latency_ms: number; error?: string };
  kv: { bound: boolean; ok: boolean; latency_ms: number };
  r2?: { bound: boolean; ok: boolean; latency_ms: number };
  anthropic?: { configured: boolean };
  sessionSigning?: { configured: boolean };
  authFastPath?: {
    session_pass: {
      configured: boolean;
      this_request: "pass" | "session-db" | "unknown";
      client_sent_pass?: boolean;
    };
    config_cache: Record<string, {
      ttl_seconds: number; client_poll_seconds: number;
      state: "hit" | "miss" | "bypass"; ttl_shorter_than_poll: boolean;
    }>;
    reading: string;
  };
  scm?: { configured: boolean; ok: boolean; latency_ms: number; error?: string };
  counts: {
    users_active: number;
    users_invited: number;
    users_disabled: number;
    audit_24h: number;
    audit_7d: number;
    sensitive_24h: number;
    last_event_at: string | null;
  };
};

type AuditRow = {
  id: number | string;
  created_at: string;
  actor_id: number | string | null;
  actor_email: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  summary: string | null;
};

type LedgerPayload = {
  check: string;
  label: string;
  ok: boolean;
  status: "ok" | "warn" | "unknown";
  configured: boolean;
  issueCount: number;
  asOf?: string;
  error?: string;
};
type AuditFeed = {
  own_only?: boolean;
  success: boolean;
  data: AuditRow[];
  summary: {
    byAction: Array<{ action: string; n: number }>;
    byResource: Array<{ resource: string; n: number }>;
  };
};

type ClientErrorsSummary = {
  success: boolean;
  days: number;
  data: Array<{
    dedup_hash: string;
    message: string;
    route: string;
    build_id: string;
    count: number;
    affected_users: number;
    last_seen_at: string;
  }>;
  totals: { errors: number; occurrences: number };
  error?: string;
};

type Range = "24h" | "7d" | "30d" | "90d";
const RANGES: Range[] = ["24h", "7d", "30d", "90d"];

const SLOW_MS = 2500;
const VERY_SLOW_MS = 6000;

type Tone = "green" | "amber" | "red" | "loading";

function StatCard({
  icon,
  label,
  value,
  sub,
  tone = "neutral",
}: {
  icon: ReactNode;
  label: string;
  value: string | number;
  sub?: string;
  tone?: "neutral" | "accent" | "warning" | "error";
}) {
  const bar = {
    neutral: "bg-border",
    accent: "bg-accent",
    warning: "bg-amber-500",
    error: "bg-err",
  }[tone];
  const valC = {
    neutral: "text-ink",
    accent: "text-accent",
    warning: "text-amber-700 dark:text-amber-300",
    error: "text-err",
  }[tone];
  const icoC = {
    neutral: "text-ink-muted",
    accent: "text-accent",
    warning: "text-amber-600 dark:text-amber-300",
    error: "text-err",
  }[tone];
  return (
    <div className="relative overflow-hidden rounded-lg border border-border bg-surface px-4 py-3 shadow-stone">
      <span className={cn("absolute left-0 top-0 h-full w-[3px]", bar)} aria-hidden />
      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
        <span className={icoC}>{icon}</span>
        <span>{label}</span>
      </div>
      <div
        className={cn(
          "mt-1.5 font-display text-[22px] font-extrabold leading-none tracking-tight",
          valC
        )}
      >
        {typeof value === "number" ? value.toLocaleString() : value}
      </div>
      {sub && <div className="mt-1 text-[10.5px] text-ink-muted">{sub}</div>}
    </div>
  );
}

function HealthBanner({ tone, label, detail }: { tone: Tone; label: string; detail: string }) {
  const cls: Record<Tone, string> = {
    green: "border-synced/40 bg-synced/10 text-synced",
    amber: "border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300",
    red: "border-err/40 bg-err/10 text-err",
    loading: "border-border bg-surface text-ink-muted",
  };
  const dot: Record<Tone, string> = {
    green: "bg-synced",
    amber: "bg-amber-500",
    red: "bg-err",
    loading: "bg-ink-muted",
  };
  return (
    <div className={cn("flex items-center gap-3 rounded-lg border p-3", cls[tone])}>
      <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", dot[tone], tone !== "loading" && "animate-pulse")} />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-semibold">{label}</div>
        {detail && <div className="mt-0.5 text-[11px] opacity-90">{detail}</div>}
      </div>
    </div>
  );
}

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

export function SystemHealth() {
  const [range, setRange] = useState<Range>("24h");
  const [sensitiveOnly, setSensitiveOnly] = useState(false);
  const { can } = useAuth();
  const isOwner = can("*");

  const live = useQuery<LivePayload>("/api/admin/health/live", () => api.get("/api/admin/health/live"));
  const ledger = useQuery<LedgerPayload>(
    "/api/admin/health/ledger",
    () => api.get("/api/admin/health/ledger"),
    [],
    { enabled: isOwner }
  );
  const clientErrors = useQuery<ClientErrorsSummary>(
    "/api/client-errors/summary?days=7",
    () => api.get("/api/client-errors/summary?days=7"),
    [],
    { enabled: isOwner }
  );
  const feed = useQuery<AuditFeed>("/api/admin/health/audit-feed?range=::",
    () =>
      api.get(
        `/api/admin/health/audit-feed?range=${range}${sensitiveOnly ? "&sensitive=1" : ""}`
      ),
    [range, sensitiveOnly]
  );

  const d = live.data;
  const banner = useMemo<{ tone: Tone; label: string; detail: string }>(() => {
    if (!d) return { tone: "loading", label: "Checking…", detail: "" };
    const detail = `DB ${fmtMs(d.db.latency_ms)} · KV ${d.kv.bound ? fmtMs(d.kv.latency_ms) : "—"} · ${d.counts.users_active} active users`;
    if (!d.db.ok)
      return { tone: "red", label: "Database unreachable", detail: d.db.error || detail };
    if (d.db.latency_ms >= VERY_SLOW_MS)
      return {
        tone: "red",
        label: `Database very slow (${fmtMs(d.db.latency_ms)}) — cold-connection stall`,
        detail,
      };
    const scmDown = !!(d.scm && d.scm.configured && !d.scm.ok);
    const r2Down = !!(d.r2 && d.r2.bound && !d.r2.ok);
    if (scmDown || r2Down) {
      const which = [scmDown && "SCM stack", r2Down && "R2 storage"].filter(Boolean).join(" + ");
      return {
        tone: "red",
        label: `${which} unreachable`,
        detail: (scmDown && d.scm?.error) || detail,
      };
    }
    if (!d.ok || d.db.latency_ms >= SLOW_MS || (d.kv.bound && !d.kv.ok))
      return {
        tone: "amber",
        label: "Investigate — connection warming up",
        detail,
      };
    return { tone: "green", label: "All systems normal", detail };
  }, [d]);

  const rows = feed.data?.data ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="System · Health"
        title="System Health"
        actions={
          <div className="flex items-center gap-3">
            <Button
              variant="secondary"
              icon={<RefreshCw size={14} className={live.loading ? "animate-spin" : undefined} />}
              onClick={() => {
                live.reload();
                feed.reload();
                if (isOwner) {
                  ledger.reload();
                  clientErrors.reload();
                }
              }}
            >
              Refresh
            </Button>
          </div>
        }
      />

      <HealthBanner tone={banner.tone} label={banner.label} detail={banner.detail} />

      {live.error && (
        <div className="rounded-md border border-err/40 bg-err/5 p-3 text-[12px] text-err">
          Failed to load live health: {live.error}
        </div>
      )}

      {!live.data && live.loading ? (
        <ListSkeleton rows={3} />
      ) : (
        d && (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatCard
                icon={<Gauge size={14} />}
                label="DB latency"
                value={fmtMs(d.db.latency_ms)}
                sub={d.db.ok ? "Live request-path ping" : "Ping failed"}
                tone={!d.db.ok || d.db.latency_ms >= VERY_SLOW_MS ? "error" : d.db.latency_ms >= SLOW_MS ? "warning" : "accent"}
              />
              <StatCard
                icon={<Database size={14} />}
                label="KV cache"
                value={d.kv.bound ? fmtMs(d.kv.latency_ms) : "—"}
                sub={d.kv.bound ? (d.kv.ok ? "Reachable" : "Unreachable") : "Not bound"}
                tone={d.kv.bound && !d.kv.ok ? "warning" : "neutral"}
              />
              <StatCard
                icon={<Users size={14} />}
                label="Active users"
                value={d.counts.users_active}
                sub={`${d.counts.users_invited} invited · ${d.counts.users_disabled} disabled`}
              />
              <StatCard
                icon={<Activity size={14} />}
                label="Audit events 24h"
                value={d.counts.audit_24h}
                sub={`${d.counts.audit_7d} in 7d`}
                tone={d.counts.sensitive_24h > 0 ? "warning" : "neutral"}
              />
              {isOwner && (
                <StatCard
                  icon={<ClipboardCheck size={14} />}
                  label="Ledger integrity"
                  value={
                    ledger.loading && !ledger.data
                      ? "…"
                      : !ledger.data || ledger.data.status === "unknown"
                        ? "—"
                        : ledger.data.issueCount
                  }
                  sub={
                    !ledger.data
                      ? ledger.error || "Checking…"
                      : ledger.data.status === "unknown"
                        ? ledger.data.error || "Not set up"
                        : ledger.data.issueCount === 0
                          ? "No silent stock writes"
                          : `${ledger.data.issueCount} doc${ledger.data.issueCount === 1 ? "" : "s"} moved stock on paper only`
                  }
                  tone={
                    !ledger.data || ledger.data.status === "unknown"
                      ? "neutral"
                      : ledger.data.issueCount > 0
                        ? "error"
                        : "accent"
                  }
                />
              )}
              <StatCard
                icon={<Boxes size={14} />}
                label="SCM stack"
                value={d.scm ? (d.scm.configured ? fmtMs(d.scm.latency_ms) : "—") : "—"}
                sub={
                  !d.scm || !d.scm.configured
                    ? "Not set up"
                    : d.scm.ok
                      ? "Reachable"
                      : d.scm.error || "Unreachable"
                }
                tone={d.scm && d.scm.configured && !d.scm.ok ? "error" : "neutral"}
              />
              <StatCard
                icon={<HardDrive size={14} />}
                label="R2 storage"
                value={d.r2 ? (d.r2.bound ? fmtMs(d.r2.latency_ms) : "—") : "—"}
                sub={
                  !d.r2 || !d.r2.bound
                    ? "Not bound"
                    : d.r2.ok
                      ? "Reachable"
                      : "Unreachable"
                }
                tone={d.r2 && d.r2.bound && !d.r2.ok ? "error" : "neutral"}
              />
              <StatCard
                icon={<KeyRound size={14} />}
                label="Anthropic key"
                value={d.anthropic ? (d.anthropic.configured ? "Set" : "Missing") : "—"}
                sub={
                  !d.anthropic
                    ? "Unknown"
                    : d.anthropic.configured
                      ? "Reading documents with AI is on"
                      : "Reading documents with AI is off"
                }
                tone={d.anthropic && !d.anthropic.configured ? "warning" : "neutral"}
              />
              <StatCard
                icon={<KeyRound size={14} />}
                label="Signed sessions"
                value={d.sessionSigning ? (d.sessionSigning.configured ? "On" : "Off") : "—"}
                sub={
                  !d.sessionSigning
                    ? "Unknown"
                    : d.sessionSigning.configured
                      ? "Requests skip the authorization re-read"
                      : "Who may see what is checked again every time"
                }
                tone={d.sessionSigning && !d.sessionSigning.configured ? "warning" : "neutral"}
              />
              {/* ...and whether it FIRED. A key can be set while every request
                  still pays the database — that is docs/bugs/0593 exactly, and
                  nothing on any screen could tell the two apart. */}
              <StatCard
                icon={<KeyRound size={14} />}
                label="This request's authorization"
                value={
                  !d.authFastPath ? "—"
                    : d.authFastPath.session_pass.this_request === "pass" ? "Fast path"
                      : d.authFastPath.session_pass.this_request === "session-db" ? "Database"
                        : "Not reported"
                }
                sub={
                  !d.authFastPath
                    ? "Unknown"
                    : d.authFastPath.session_pass.this_request === "pass"
                      ? "It skipped the authorization re-read"
                      : d.authFastPath.session_pass.this_request === "session-db"
                        ? "Who may see what was checked again"
                        : d.authFastPath.session_pass.client_sent_pass
                          ? "The browser sent a pass but the server lost the record"
                          : "The browser had no pass to send — expired, or never stored"
                }
                tone={
                  d.authFastPath?.session_pass.this_request === "session-db"
                    ? "warning"
                    : "neutral"
                }
              />
            </div>

            {d.authFastPath && (
              <p className="mt-3 text-[12.5px] leading-relaxed text-ink-secondary">
                {d.authFastPath.reading}
                {Object.entries(d.authFastPath.config_cache)
                  .filter(([, f]) => f.ttl_shorter_than_poll)
                  .map(([name, f]) => (
                    <span key={name} className="ml-1 text-warning-text">
                      {name}: kept {f.ttl_seconds}s, asked for every {f.client_poll_seconds}s.
                    </span>
                  ))}
              </p>
            )}

            <div className="rounded-lg border border-border bg-surface px-5 py-5 shadow-stone">
              <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
                <Gauge size={13} className="text-accent" /> Database / connection
              </div>
              <div className="font-display text-[26px] font-extrabold leading-none tracking-tight text-ink">
                {fmtMs(d.db.latency_ms)}
                <span className="ml-2 text-[12px] font-normal text-ink-muted">
                  this check{" "}
                  {d.counts.last_event_at && (
                    <>· last write {relativeTime(d.counts.last_event_at)}</>
                  )}
                </span>
              </div>
              <p className="mt-3 text-[11.5px] leading-relaxed text-ink-secondary">
                A warm ping is well under a second. Anything over ~{SLOW_MS / 1000}s means the
                pooled DB connection went cold and is re-establishing — the Hyperdrive cold-start
                stall behind the occasional "Failed to fetch". Reads now auto-retry once the
                connection warms, so users recover instead of erroring; the lasting fix is moving
                Supabase off the micro tier.
              </p>
            </div>

            <HubReportLine />
            <JobsPanel />
            <QueuesPanel />
            <KeptAnswersPanel />
            <GithubChecksPanel />
            <ServicesPanel />
            <DatabasePanel />
            <LoginsPanel />

            <div className="rounded-lg border border-border bg-surface px-5 py-5 shadow-stone">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
                  Audit feed — recent changes
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSensitiveOnly((v) => !v)}
                    className={cn(
                      "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[10.5px] font-semibold transition-colors",
                      sensitiveOnly
                        ? "border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300"
                        : "border-border bg-surface text-ink-secondary hover:border-accent/40 hover:text-accent"
                    )}
                    title="Show only security-sensitive actions (user disable/delete/reset, role changes, finance, TOTP)"
                  >
                    <ShieldAlert size={12} /> Sensitive only
                  </button>
                  <div className="inline-flex rounded-md border border-border bg-surface p-0.5">
                    {RANGES.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setRange(r)}
                        className={cn(
                          "h-6 rounded px-2 text-[10.5px] font-semibold transition-colors",
                          range === r
                            ? "bg-accent text-white"
                            : "text-ink-secondary hover:text-accent"
                        )}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {(feed.data?.summary.byAction.length ?? 0) > 0 && (
                <div className="mb-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
                  <DashboardBreakdown
                    title="By action"
                    items={(feed.data?.summary.byAction ?? []).map((a) => ({
                      label: a.action,
                      count: a.n,
                    }))}
                  />
                  <DashboardBreakdown
                    title="By resource"
                    items={(feed.data?.summary.byResource ?? []).map((a) => ({
                      label: a.resource,
                      count: a.n,
                    }))}
                  />
                </div>
              )}

              {feed.data?.own_only && <p className="mb-2 text-[12px] text-ink-muted">Only the changes you made yourself are listed.</p>}
              {feed.loading && rows.length === 0 ? (
                <ListSkeleton rows={4} />
              ) : rows.length === 0 ? (
                <div className="py-6 text-center text-[12px] text-ink-muted">
                  No {sensitiveOnly ? "sensitive " : ""}events in the last {range}.
                </div>
              ) : (
                <DataTable<AuditRow>
                  tableId="system-health-audit"
                  exportName="audit-log"
                  exportXlsx
                  columns={AUDIT_COLUMNS}
                  rows={rows}
                  getRowKey={(r) => r.id}
                />
              )}
            </div>

            {isOwner && <ClientErrorsPanel q={clientErrors} />}

            {isOwner && <PerformancePanel />}
          </>
        )
      )}
    </div>
  );
}


type ClientErrorRow = ClientErrorsSummary["data"][number];

const AUDIT_COLUMNS: Column<AuditRow>[] = [
  {
    key: "when", label: "When", getValue: (r) => r.created_at,
    render: (r) => <span className="font-mono text-[10.5px] text-ink-muted" title={r.created_at}>{relativeTime(r.created_at)}</span>,
  },
  {
    key: "who", label: "Who", getValue: (r) => r.actor_email || (r.actor_id ? `#${r.actor_id}` : "system"),
    render: (r) => r.actor_email || (r.actor_id ? `#${r.actor_id}` : "system"),
  },
  { key: "action", label: "Action", getValue: (r) => r.action, render: (r) => <span className="font-mono text-[10.5px] text-ink">{r.action}</span> },
  {
    key: "what", label: "What",
    getValue: (r) => r.summary || [r.entity_type, r.entity_id].filter(Boolean).join(" "),
    render: (r) => r.summary || [r.entity_type, r.entity_id].filter(Boolean).join(" ") || "—",
  },
];

const CLIENT_ERROR_COLUMNS: Column<ClientErrorRow>[] = [
  { key: "route", label: "Route", getValue: (r) => r.route, render: (r) => <span className="font-mono text-[10.5px] text-ink">{r.route || "—"}</span> },
  {
    key: "message", label: "Message", width: "448px", getValue: (r) => r.message,
    render: (r) => <span title={r.build_id ? `build ${r.build_id}` : undefined}>{r.message}</span>,
  },
  { key: "count", label: "Count", align: "right", getValue: (r) => r.count, render: (r) => <span className="font-semibold text-ink">{r.count.toLocaleString()}</span> },
  { key: "users", label: "Users", align: "right", getValue: (r) => r.affected_users, render: (r) => r.affected_users },
  {
    key: "lastSeen", label: "Last seen", getValue: (r) => r.last_seen_at,
    render: (r) => <span className="font-mono text-[10.5px] text-ink-muted" title={r.last_seen_at}>{relativeTime(r.last_seen_at)}</span>,
  },
];

function ClientErrorsPanel({ q }: { q: QueryState<ClientErrorsSummary> }) {
  const rows = q.data?.data ?? [];
  return (
    <div className="rounded-lg border border-border bg-surface px-5 py-5 shadow-stone">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
          <Bug size={13} className={rows.length > 0 ? "text-err" : "text-accent"} />
          Client errors — last 7 days
        </div>
        {q.data && (
          <span className="text-[10.5px] text-ink-muted">
            {q.data.totals.errors} distinct · {q.data.totals.occurrences} occurrence
            {q.data.totals.occurrences === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {q.loading && !q.data ? (
        <ListSkeleton rows={3} />
      ) : q.error || (q.data && !q.data.success) ? (
        <div className="py-4 text-center text-[12px] text-ink-muted">
          Could not load client errors{q.data?.error ? `: ${q.data.error}` : ""}.
        </div>
      ) : rows.length === 0 ? (
        <div className="py-6 text-center text-[12px] text-ink-muted">
          No client errors reported in the last 7 days.
        </div>
      ) : (
        <DataTable<ClientErrorRow>
          tableId="system-health-client-errors"
          exportName="client-errors"
          exportXlsx
          columns={CLIENT_ERROR_COLUMNS}
          rows={rows}
          getRowKey={(r) => r.dedup_hash}
        />
      )}
    </div>
  );
}
