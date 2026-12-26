import { useSearchParams } from "react-router-dom";
import { Timer } from "lucide-react";
import { ListSkeleton } from "../../components/Skeleton";
import { useQuery } from "../../hooks/useQuery";
import { api } from "../../api/client";
import { cn } from "../../lib/utils";

/** One API address over a window, as GET /api/admin/health/perf sends it. */
export type PerfRoute = {
  method: string;
  route: string;
  company?: string;
  n: number;
  p50: string;
  p95: string;
  p99: string;
  "over3s%": string;
};

type PerfWindow = {
  requests: number;
  slowRequests: number;
  slowSharePct: number | null;
  slowest: PerfRoute[];
  busiest: PerfRoute[];
  writesByCompany: PerfRoute[];
};

/** One outside host over the last 24 hours. */
export type PerfHost = { host: string; n: number; failures: number; avg: string; max: string };

/** The answer of GET /api/admin/health/perf: not set up, unreadable, or the figures. */
export type PerfPayload =
  | { configured: false; needs: string[] }
  | { configured: true; ok: false; error: string }
  | { configured: true; ok: true; slowMs: number; minCount: number; windows: Record<PerfRange, PerfWindow>; egress?: PerfHost[] };

type PerfRange = "24h" | "7d";
const RANGE_LABEL: Record<PerfRange, string> = { "24h": "Last 24 hours", "7d": "Last 7 days" };

const secs = (ms: string) => {
  const n = Number(ms);
  if (ms === "-" || !Number.isFinite(n)) return "—";
  return n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${n} ms`;
};

function RouteTable({ title, hint, rows, company }: { title: string; hint: string; rows: PerfRoute[]; company?: boolean }) {
  return (
    <div className="mt-5">
      <div className="text-[13px] font-semibold text-ink">{title}</div>
      <div className="text-[11px] text-ink-muted">{hint}</div>
      {rows.length === 0 ? (
        <div className="py-3 text-[12px] text-ink-muted">Nothing to show for this period.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="mt-2 w-full text-[12px]">
            <thead>
              <tr className="border-b border-border text-left text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
                <th className="py-2 pr-3">API</th>
                {company && <th className="py-2 pr-3">Company no.</th>}
                <th className="py-2 pr-3 text-right">Times used</th>
                <th className="py-2 pr-3 text-right">Typical wait</th>
                <th className="py-2 pr-3 text-right">19 in 20 within</th>
                <th className="py-2 pr-3 text-right">99 in 100 within</th>
                <th className="py-2 text-right">Over 3 s</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.method} ${r.route} ${r.company ?? ""}`} className="border-b border-border/60 last:border-0">
                  <td className="break-all py-2 pr-3 font-mono text-[11px] text-ink">{r.method} {r.route}</td>
                  {company && <td className="py-2 pr-3">{r.company}</td>}
                  <td className="py-2 pr-3 text-right font-semibold text-ink">{r.n.toLocaleString()}</td>
                  <td className="whitespace-nowrap py-2 pr-3 text-right">{secs(r.p50)}</td>
                  <td className="whitespace-nowrap py-2 pr-3 text-right">{secs(r.p95)}</td>
                  <td className="whitespace-nowrap py-2 pr-3 text-right">{secs(r.p99)}</td>
                  <td className={cn("whitespace-nowrap py-2 text-right", Number(r["over3s%"]) > 0 && "font-semibold text-err")}>
                    {r["over3s%"] === "-" ? "—" : `${r["over3s%"]}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function OutsideTable({ rows }: { rows: PerfHost[] }) {
  return (
    <div className="mt-5">
      <div className="text-[13px] font-semibold text-ink">Outside services</div>
      <div className="text-[11px] text-ink-muted">
        Calls the system made to other services in the last 24 hours. Failed means an error answer, no answer, or too slow to wait for.
      </div>
      {rows.length === 0 ? (
        <div className="py-3 text-[12px] text-ink-muted">No calls recorded yet.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="mt-2 w-full text-[12px]">
            <thead>
              <tr className="border-b border-border text-left text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
                <th className="py-2 pr-3">Service address</th>
                <th className="py-2 pr-3 text-right">Calls</th>
                <th className="py-2 pr-3 text-right">Failed</th>
                <th className="py-2 pr-3 text-right">Average wait</th>
                <th className="py-2 text-right">Longest wait</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.host} className="border-b border-border/60 last:border-0">
                  <td className="break-all py-2 pr-3 font-mono text-[11px] text-ink">{r.host}</td>
                  <td className="py-2 pr-3 text-right font-semibold text-ink">{r.n.toLocaleString()}</td>
                  <td className={cn("py-2 pr-3 text-right", r.failures > 0 && "font-semibold text-err")}>{r.failures.toLocaleString()}</td>
                  <td className="whitespace-nowrap py-2 pr-3 text-right">{secs(r.avg)}</td>
                  <td className="whitespace-nowrap py-2 text-right">{secs(r.max)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function PerformancePanel() {
  const q = useQuery<PerfPayload>("/api/admin/health/perf", () => api.get("/api/admin/health/perf"));
  const [params, setParams] = useSearchParams();
  const range: PerfRange = params.get("perf") === "7d" ? "7d" : "24h";
  const data = q.data;
  const ready = data && data.configured && data.ok ? data : null;
  const w = ready?.windows[range];

  return (
    <div className="rounded-lg border border-border bg-surface px-5 py-5 shadow-stone">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
          <Timer size={13} className="text-accent" />
          Slow and busy APIs
        </div>
        {ready && (
          <div className="inline-flex rounded-md border border-border bg-surface p-0.5">
            {(Object.keys(RANGE_LABEL) as PerfRange[]).map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={range === r}
                onClick={() => setParams((p) => { p.set("perf", r); return p; }, { replace: true })}
                className={cn(
                  "h-6 rounded px-2 text-[10.5px] font-semibold transition-colors",
                  range === r ? "bg-accent text-white" : "text-ink-secondary hover:text-accent",
                )}
              >
                {RANGE_LABEL[r]}
              </button>
            ))}
          </div>
        )}
      </div>

      {q.loading && !data ? (
        <ListSkeleton rows={3} />
      ) : q.error || !data ? (
        <div className="py-4 text-center text-[12px] text-ink-muted">Could not load the speed figures{q.error ? `: ${q.error}` : ""}.</div>
      ) : !data.configured ? (
        <div className="py-4 text-[12px] leading-relaxed text-ink-secondary">
          <div className="font-semibold text-ink">Not set up yet. Two secrets turn this on.</div>
          <p className="mt-1">
            Add these to the server (Cloudflare Worker secrets):{" "}
            <span className="font-mono">{data.needs.join(", ")}</span>. The token needs only the permission
            Account Analytics: Read. Speed figures are already being recorded; this screen just cannot read them yet.
          </p>
        </div>
      ) : !data.ok ? (
        <div className="py-4 text-center text-[12px] text-err">Could not read the speed figures: {data.error}</div>
      ) : w && w.requests === 0 ? (
        <div className="py-6 text-center text-[12px] text-ink-muted">No requests recorded in this period.</div>
      ) : (
        w && (
          <>
            <p className="mt-3 text-[12.5px] text-ink-secondary">
              <span className="font-display text-[22px] font-extrabold text-ink">
                {w.slowSharePct === null ? "—" : `${w.slowSharePct}%`}
              </span>{" "}
              of requests took longer than {ready!.slowMs / 1000} seconds (
              {w.slowRequests.toLocaleString()} of {w.requests.toLocaleString()}).
            </p>
            <RouteTable title="Slowest APIs" hint={`Only APIs used at least ${ready!.minCount} times in the period.`} rows={w.slowest} />
            <RouteTable title="Busiest APIs" hint="Used the most, whether fast or slow." rows={w.busiest} />
            <RouteTable title="Saving and editing, by company" hint="Actions that change data, ordered by total server time." rows={w.writesByCompany} company />
          </>
        )
      )}
      {ready && <OutsideTable rows={ready.egress ?? []} />}
    </div>
  );
}
