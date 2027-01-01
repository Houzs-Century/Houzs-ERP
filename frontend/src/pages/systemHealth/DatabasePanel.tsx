import { useState, type ReactNode } from "react";
import { Database } from "lucide-react";
import { Button } from "../../components/Button";
import { ListSkeleton } from "../../components/Skeleton";
import { useQuery } from "../../hooks/useQuery";
import { api } from "../../api/client";
import { cn } from "../../lib/utils";
import { fmtDate, fmtDateTime, fmtTime } from "../../../../shared/src/vendor/shared/format";


type Verdict = "ok" | "warning" | "critical";
type Metric<T = object> =
  | ({ ok: true; value: number; limit: number | null; threshold: string; verdict: Verdict } & T)
  | { ok: false; error: string };

export type DatabaseHealth = {
  ok: boolean;
  error?: string;
  checkedAt: string;
  limitedVisibility: boolean;
  visibilityNote: string | null;
  server?: Metric<{ startedAt: string }>;
  longTransactions: Metric<{
    sessions: Array<{ seconds: number; state: string | null; waitEventType: string | null; query: string | null }>;
  }>;
  lockWaits: Metric<{ longestWaitSeconds: number | null }>;
  connections: Metric<{ poolerCap: number; accounts?: Array<{ account: string; used: number }> }>;
  databaseSize: Metric<{ largestTables: Array<{ name: string; bytes: number }> }>;
  tempFiles: Metric<{ tempFiles: number; statsReset: string | null }>;
};

type MemoryFigures = { totalBytes: number; availableBytes: number; swapTotalBytes: number; swapUsedBytes: number; load1: number | null; connections: number | null };

export type DatabaseMemory = {
  now:
    | { ok: true; at: string; verdict: "ok" | "warning"; leftPercent: number; swapUsedPercent: number | null; load1: number | null; connections: number | null }
    | { ok: false; error: string };
  samples: Array<{
    at: string;
    tight: boolean;
    memory: ({ ok: true } & MemoryFigures) | { ok: false; error: string };
    sessions: {
      groups: Array<{ account: string; app: string; state: string; count: number }>;
      longest: { seconds: number; account: string; app: string; shape: string } | null;
    } | null;
  }>;
};

const PILL: Record<Verdict, { label: string; cls: string }> = {
  ok: { label: "OK", cls: "border-synced/40 bg-synced/10 text-synced" },
  warning: { label: "Warning", cls: "border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300" },
  critical: { label: "Critical", cls: "border-err/40 bg-err/10 text-err" },
};

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function seconds(s: number): string {
  return s < 120 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`;
}

function Row({
  label,
  metric,
  shown,
  detail,
}: {
  label: string;
  metric: Metric;
  shown: (value: number) => string;
  detail?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start gap-3 border-t border-border py-3 first:border-t-0">
      <div className="w-44 shrink-0 text-[12.5px] font-semibold text-ink">{label}</div>
      {metric.ok ? (
        <>
          <span
            className={cn(
              "inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-[10.5px] font-semibold",
              PILL[metric.verdict].cls,
            )}
          >
            {PILL[metric.verdict].label}
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-display text-[15px] font-extrabold tracking-tight text-ink">
              {shown(metric.value)}
              {metric.limit !== null && (
                <span className="ml-1 text-[12px] font-normal text-ink-muted">/ {shown(metric.limit)}</span>
              )}
            </div>
            <div className="mt-0.5 text-[11px] text-ink-muted">{metric.threshold}</div>
            {detail}
          </div>
        </>
      ) : (
        <div className="min-w-0 flex-1 text-[12px] text-err">Could not read: {metric.error}</div>
      )}
    </div>
  );
}

const PATH = "/api/admin/health/database";
const MEMORY_PATH = "/api/admin/health/database/memory";
const HOUR_MS = 3_600_000;
const KEPT_HOURS = 4 * 24;

function memoryLine(m: DatabaseMemory["samples"][number]["memory"]): string {
  if (!m.ok) return `not measured: ${m.error}`;
  const parts = [`${formatBytes(m.availableBytes)} of ${formatBytes(m.totalBytes)} memory free`];
  if (m.swapTotalBytes > 0) parts.push(`${formatBytes(m.swapUsedBytes)} of ${formatBytes(m.swapTotalBytes)} swap used`);
  if (m.load1 !== null) parts.push(`load ${m.load1}`);
  if (m.connections !== null) parts.push(`${m.connections} connections`);
  return parts.join(", ");
}

function MemoryHistory() {
  const [hoursAgo, setHoursAgo] = useState(0);
  const from = new Date(Math.floor(Date.now() / HOUR_MS - hoursAgo) * HOUR_MS);
  const hour = from.toISOString().slice(0, 13);
  const q = useQuery<DatabaseMemory>(MEMORY_PATH, () => api.get(`${MEMORY_PATH}?hour=${hour}`), [hour]);

  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-secondary">
        <Button variant="secondary" disabled={hoursAgo >= KEPT_HOURS} onClick={() => setHoursAgo(hoursAgo + 1)}>Earlier hour</Button>
        <span>From {fmtDateTime(from)}</span>
        <Button variant="secondary" disabled={hoursAgo === 0} onClick={() => setHoursAgo(hoursAgo - 1)}>Later hour</Button>
      </div>
      {q.error ? (
        <div className="mt-2 text-[11px] text-err">Could not load the records: {q.error}</div>
      ) : !q.data ? (
        <div className="mt-2"><ListSkeleton rows={3} /></div>
      ) : q.data.samples.length === 0 ? (
        <div className="mt-2 text-[11px] text-ink-muted">Nothing was recorded in this hour.</div>
      ) : (
        <ul className="mt-2 space-y-2">
          {q.data.samples.map((s) => (
            <li key={s.at} className="text-[11px] text-ink-secondary">
              <div className={cn(s.tight && "text-amber-800 dark:text-amber-300")}>
                <span className="font-semibold">{fmtTime(s.at)}</span> {memoryLine(s.memory)}
              </div>
              {s.sessions ? (
                <>
                  <div className="text-ink-muted">{s.sessions.groups.map((g) => `${g.account} via ${g.app}, ${g.state}: ${g.count}`).join("; ")}</div>
                  {s.sessions.longest && (
                    <div className="break-words text-ink-muted">
                      Longest running, {seconds(s.sessions.longest.seconds)}: <span className="font-mono text-[10.5px]">{s.sessions.longest.shape}</span>
                    </div>
                  )}
                </>
              ) : (
                <div className="text-ink-muted">The open connections were not recorded at this time</div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MemoryRow() {
  const [open, setOpen] = useState(false);
  const q = useQuery<DatabaseMemory>(`${MEMORY_PATH}#now`, () => api.get(MEMORY_PATH));
  const now = q.data?.now;
  if (!now && !q.error) return null;
  const why = q.error ?? (now && !now.ok ? now.error : null);

  return (
    <div className="flex flex-wrap items-start gap-3 border-b border-border py-3">
      <div className="w-44 shrink-0 text-[12.5px] font-semibold text-ink">Memory</div>
      <span
        className={cn(
          "inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-[10.5px] font-semibold",
          now?.ok ? PILL[now.verdict].cls : "border-border text-ink-muted",
        )}
      >
        {now?.ok ? PILL[now.verdict].label : "Not measured"}
      </span>
      <div className="min-w-0 flex-1">
        {now?.ok ? (
          <>
            <div className="font-display text-[15px] font-extrabold tracking-tight text-ink">{now.leftPercent}% free</div>
            {now.verdict === "warning" && <div className="mt-0.5 text-[11.5px] text-ink">The database server is short of memory.</div>}
            <div className="mt-1 text-[11px] text-ink-secondary">
              {now.swapUsedPercent !== null && `Overflow space on disk (swap) ${now.swapUsedPercent}% used. `}
              Measured {fmtDateTime(now.at)}
            </div>
          </>
        ) : (
          <div className="text-[12px] text-ink-muted">{why}</div>
        )}
        <div className="mt-0.5 text-[11px] text-ink-muted">Warning below 10% free, or above 70% of the swap used</div>
        <button type="button" className="mt-1 text-[11px] font-semibold text-accent" onClick={() => setOpen(!open)}>
          {open ? "Hide the records" : "Show the records of the last 4 days"}
        </button>
        {open && <MemoryHistory />}
      </div>
    </div>
  );
}

export function DatabasePanel() {
  const q = useQuery<DatabaseHealth>(PATH, () => api.get(PATH));
  const d = q.data;

  return (
    <div className="rounded-lg border border-border bg-surface px-5 py-5 shadow-stone">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
          <Database size={13} className="text-accent" /> Database load
        </div>
        {d?.checkedAt && <span className="text-[10.5px] text-ink-muted">Checked {fmtDateTime(d.checkedAt)}</span>}
      </div>

      <MemoryRow />
      {q.loading && !d ? (
        <ListSkeleton rows={5} />
      ) : q.error || !d || !d.ok ? (
        <div className="py-4 text-center text-[12px] text-ink-muted">
          Could not load the database figures{q.error ? `: ${q.error}` : d?.error ? `: ${d.error}` : ""}.
        </div>
      ) : (
        <>
          {d.limitedVisibility && d.visibilityNote && (
            <div className="mb-3 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-[11.5px] text-amber-800 dark:text-amber-300">
              {d.visibilityNote}
            </div>
          )}
          {d.server && (
            <Row
              label="Answer time"
              metric={d.server}
              shown={(ms) => `${ms} ms`}
              detail={
                d.server.ok && (
                  <div className="mt-1 text-[11px] text-ink-secondary">Last database restart {fmtDateTime(d.server.startedAt)}</div>
                )
              }
            />
          )}
          <Row
            label="Long-running transactions"
            metric={d.longTransactions}
            shown={String}
            detail={
              d.longTransactions.ok &&
              d.longTransactions.sessions.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {d.longTransactions.sessions.map((s, i) => (
                    <li key={i} className="text-[11px] text-ink-secondary">
                      <span className="font-semibold">{seconds(s.seconds)}</span> · {s.state ?? "unknown"}
                      {s.waitEventType ? ` · waiting on ${s.waitEventType}` : ""}
                      {s.query && <div className="truncate font-mono text-[10.5px] text-ink-muted">{s.query}</div>}
                    </li>
                  ))}
                </ul>
              )
            }
          />
          <Row
            label="Lock waits"
            metric={d.lockWaits}
            shown={String}
            detail={
              d.lockWaits.ok &&
              d.lockWaits.longestWaitSeconds !== null && (
                <div className="mt-1 text-[11px] text-ink-secondary">
                  Longest wait {seconds(d.lockWaits.longestWaitSeconds)}
                </div>
              )
            }
          />
          <Row
            label="Connections"
            metric={d.connections}
            shown={String}
            detail={
              d.connections.ok && (
                <div className="mt-1 text-[11px] text-ink-secondary">
                  {d.connections.accounts?.map((a) => `${a.account} ${a.used}`).join(", ")}
                  {" "}(cap for one account {d.connections.poolerCap})
                </div>
              )
            }
          />
          <Row
            label="Database size"
            metric={d.databaseSize}
            shown={formatBytes}
            detail={
              d.databaseSize.ok && (
                <ul className="mt-2 space-y-0.5">
                  {d.databaseSize.largestTables.map((t) => (
                    <li key={t.name} className="text-[11px] text-ink-secondary">
                      <span className="font-mono">{t.name}</span> {formatBytes(t.bytes)}
                    </li>
                  ))}
                </ul>
              )
            }
          />
          <Row
            label="Temporary disk"
            metric={d.tempFiles}
            shown={formatBytes}
            detail={
              d.tempFiles.ok && (
                <div className="mt-1 text-[11px] text-ink-secondary">
                  {d.tempFiles.tempFiles.toLocaleString()} temp files
                  {d.tempFiles.statsReset ? ` since ${fmtDate(d.tempFiles.statsReset)}` : ""}
                </div>
              )
            }
          />
        </>
      )}
    </div>
  );
}
