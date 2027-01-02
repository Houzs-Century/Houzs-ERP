import { useSmallViewport } from "../hooks/useSmallViewport";
import { useEffect, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ExternalLink } from "lucide-react";
import { Panel } from "../components/Panel";
import { ListSkeleton } from "../components/Skeleton";
import { EmptyState } from "../components/EmptyState";
import { useQuery } from "../hooks/useQuery";
import { QualitySummary } from "./QualitySummary";
import { DashboardPeriodPicker, useDashboardPeriod } from "../components/scm-v2/DashboardPeriod";
import { fmtDate } from "../../../shared/src/vendor/shared/format";
import { Panel as OverviewPanel } from "../components/scm-v2/OverviewKit";
import { FigureTable, type Figure } from "../components/scm-v2/FigureTable";
import { PageFilters } from "../components/scm-v2/PageFilters";
import { Donut, type Slice } from "../components/scm-v2/Charts";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { cn, formatDate } from "../lib/utils";
import { resolutionLabel, stageLabel } from "../components/StatusDot";
import type { AssrMetrics } from "../types";
import { useToday } from "../hooks/useToday";

type AssrSummaryV31 = {
  total: number;
  by_stage: { stage: string; count: number }[];
  pending_review_count: number;
  aging_count: number;
  breach_count: number;
  avg_e2e_days: number | null;
  stage_funnel: { stage: string; total: number; breached: number }[];
  csat_trend: { week: string; avg_rating: number; n: number }[];
};

const STAGE_FUNNEL_ORDER = [
  "pending_review",
  "under_verification",
  "pending_solution",
  "pending_supplier_pickup",
  "pending_item_ready",
  "pending_delivery_service",
  "completed",
] as const;

const STAGE_FUNNEL_LABEL: Record<string, string> = {
  pending_review: "Review",
  under_verification: "Verification",
  pending_solution: "Solution",
  pending_supplier_pickup: "Pickup / Return",
  pending_item_ready: "Item ready",
  pending_delivery_service: "Delivery / Service",
  completed: "Completed",
};

const DRILL_LABELS: Record<string, string> = {
  open_now: "Open cases",
  total_period: "Cases opened in the period",
  closed_period: "Cases closed in the period",
};

type DrillState =
  | { metric: string; title?: string; extra?: Record<string, string> };


/** Categories typed in different case ("Product defect" / "Product Defect")
 *  are one category. The first spelling seen names it. */
export function mergeByLabel(rows: Slice[]): Slice[] {
  const out = new Map<string, Slice>();
  for (const r of rows) {
    const k = r.label.trim().toLowerCase();
    const cur = out.get(k);
    out.set(k, cur ? { ...cur, value: cur.value + r.value } : { ...r, label: r.label.trim() });
  }
  return [...out.values()];
}

function DonutPanel({ title, data, onPick, picked, children }: { title: string; data: Slice[]; onPick: (label: string) => void; picked: string | null; children: ReactNode }) {
  const ranked = data.slice().sort((a, b) => b.value - a.value);
  const total = ranked.reduce((a, d) => a + d.value, 0);
  const top = ranked[0];
  return (
    <OverviewPanel phone="closed" title={title} note={total > 0 ? `Most: ${top.label}, ${Math.round((top.value / total) * 100)}%` : null} how={null}>
      <Donut size={112} format={(n) => n.toLocaleString()} center={{ value: total.toLocaleString(), label: "cases" }} data={ranked} onPick={onPick} picked={picked} />
      {children}
    </OverviewPanel>
  );
}

/** The cases behind the slice picked on a "What the cases are about" donut,
 *  listed under the donuts (owner 2026-10-20, like Project Overview's breakdown
 *  filtering its project list). */
const daysOld = (x: number | null) => (x == null ? "—" : `${Math.floor(x)} ${Math.floor(x) === 1 ? "day" : "days"}`);
const WHY_FIGURES: Array<Figure<DrillCase>> = [
  { k: "case", label: "Case", left: true, phone: "line", tone: () => "font-semibold text-primary", cell: (c) => c.assr_no, say: (c) => c.assr_no },
  { k: "customer", label: "Customer", left: true, phone: "name", tone: () => "max-w-[180px] truncate", cell: (c) => c.customer_name ?? "—" },
  { k: "supplier", label: "Supplier", left: true, phone: "line", tone: () => "max-w-[180px] truncate text-ink-secondary", cell: (c) => c.creditor_name ?? c.creditor_code ?? "—", say: (c) => c.creditor_name ?? c.creditor_code },
  { k: "stage", label: "Stage", left: true, phone: "line", cell: (c) => stageLabel(c.stage), say: (c) => stageLabel(c.stage) },
  { k: "complaint", label: "Complaint", left: true, phone: "line", tone: () => "max-w-[320px] truncate text-ink-secondary", cell: (c) => <span title={c.complaint_issue ?? ""}>{c.complaint_issue ?? "—"}</span>, say: (c) => (c.complaint_issue ? <span className="block w-full whitespace-normal">{c.complaint_issue}</span> : null) },
  { k: "opened", label: "Opened", phone: "off", cell: (c) => fmtDate(c.complained_date) },
  { k: "age", label: "Age", phone: "main", cell: (c) => daysOld(c.age_days) },
];
type WhyPick = { kind: "category" | "resolution"; label: string; value: string };
function WhyCases({ pick, from, to, fq, onClear }: { pick: WhyPick; from: string; to: string; fq: string; onClear: () => void }) {
  const navigate = useNavigate();
  const [data, setData] = useState<{ cases: DrillCase[]; limited: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setData(null); setErr(null);
    const params = new URLSearchParams({ metric: pick.kind === "category" ? "category_cases" : "resolution_cases", from, to, limit: "500" });
    params.set(pick.kind === "category" ? "category" : "method", pick.value);
    api.get<{ cases: DrillCase[]; limited: boolean }>(`/api/assr/metrics/drill?${params.toString()}${fq}`)
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e: unknown) => { if (!cancelled) setErr(e instanceof Error ? e.message : "Could not load the cases"); });
    return () => { cancelled = true; };
  }, [pick.kind, pick.value, from, to, fq]);
  return (
    <div className="mt-3 border-t border-border pt-3">
      <div className="mb-1 flex items-center justify-between gap-3">
        <div className="text-[13px] font-semibold text-ink">{pick.label}
          <span className="ml-2 text-[12px] font-normal text-ink-secondary">{data ? `${data.cases.length} case${data.cases.length === 1 ? "" : "s"}${data.limited ? " (first 500)" : ""}` : "Loading…"}</span></div>
        <button type="button" onClick={onClear} className="min-h-[40px] text-[12.5px] font-semibold text-primary hover:underline sm:min-h-0">Close list</button>
      </div>
      {err ? <div className="rounded-md border border-err/40 bg-err/5 p-3 text-[12px] text-err">{err}</div> : !data ? <ListSkeleton rows={4} /> : (
        <FigureTable rows={data.cases} figures={WHY_FIGURES} rowKey={(cs) => String(cs.id)} onRow={(cs) => navigate(`/assr/${cs.id}`)} rowAction={null} sort={null} height={420} empty="No cases." />
      )}
    </div>
  );
}

const QUALITY_FILTERS = ["fSupplier", "fCategory", "fCompany"] as const;
type QualityFilterKey = (typeof QUALITY_FILTERS)[number];

export function ServiceMetrics() {
  const { can } = useAuth();
  const today = useToday();
  /* This month / quarter / year or a date range, as on every dashboard (owner 2026-10-17). */
  const [period, setPeriod] = useDashboardPeriod(today, "from", "to", []);
  const [drill, setDrill] = useState<DrillState | null>(null);
  const [why, setWhy] = useState<WhyPick | null>(null);
  /* Supplier, issue category and company narrow every figure on the page (owner 2026-11-01), kept in the URL. */
  const [params, setParams] = useSearchParams();
  const fq = QUALITY_FILTERS.map((k) => [k, params.get(k) ?? ""] as const).filter(([, v]) => v).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join("");
  const setFilter = (k: QualityFilterKey, v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const companies = useQuery<{ companies: Array<{ id: number; name: string }> }>("/api/companies", () => api.get("/api/companies"));

  const canReadMetrics = can("service_cases.read");
  const metrics = useQuery<AssrMetrics>("/api/assr/metrics?from=:&to=:",
    () => api.get(`/api/assr/metrics?from=${period.from}&to=${period.to}${fq}`),
    [period.from, period.to, fq],
    { enabled: canReadMetrics }
  );
  const summary = useQuery<AssrSummaryV31>("/api/assr/summary?from=:&to=:",
    () => api.get(`/api/assr/summary?from=${period.from}&to=${period.to}${fq}`),
    [period.from, period.to, fq],
    { enabled: canReadMetrics }
  );
  const summaryAll = useQuery<AssrSummaryV31>("/api/assr/summary?from=:&to=:#all",
    () => api.get(`/api/assr/summary?from=2000-01-01&to=${today}${fq}`),
    [today, fq],
    { enabled: canReadMetrics }
  );

  const m = metrics.data;
  const s = summary.data;

  const scores = (s?.csat_trend ?? []).slice(-13);
  const satisfaction = scores.length ? scores.reduce((a, x) => a + x.avg_rating, 0) / scores.length : null;
  const whyCases = why && <WhyCases pick={why} from={period.from} to={period.to} fq={fq} onClear={() => setWhy(null)} />;

  return (
    <div>
      <QualitySummary from={period.from} to={period.to} fq={fq} periodLabel={period.label} breachNow={s?.breach_count ?? null}
        filters={(o) => (
          <div className="flex flex-wrap items-center gap-2">
            <DashboardPeriodPicker period={period} today={today} onChange={setPeriod} />
            {o && <PageFilters onClear={() => setParams((p) => { const n = new URLSearchParams(p); for (const k of QUALITY_FILTERS) n.delete(k); return n; }, { replace: true })} filters={[
              { label: "Supplier", all: "All suppliers", value: params.get("fSupplier") ?? "", onChange: (v) => setFilter("fSupplier", v), options: o.suppliers.map((x) => [x.code, x.name] as const) },
              { label: "Issue category", all: "All issue categories", value: params.get("fCategory") ?? "", onChange: (v) => setFilter("fCategory", v), options: o.categories.map((x) => [x, x] as const) },
              ...(o.companies.length > 1 ? [{ label: "Company", all: "All companies", value: params.get("fCompany") ?? "", onChange: (v: string) => setFilter("fCompany", v),
                options: o.companies.map((id) => [String(id), companies.data?.companies.find((x) => x.id === id)?.name ?? String(id)] as const) }] : []),
            ]} />}
          </div>
        )}
        onDrill={(metric) => setDrill({ metric })}
        funnel={(onStage) => summaryAll.data && summaryAll.data.stage_funnel.length > 0
          ? <StageFunnel onStage={onStage} data={summaryAll.data.stage_funnel.map((r) => r.stage === "completed" ? (s?.stage_funnel.find((x) => x.stage === "completed") ?? { ...r, total: 0, breached: 0 }) : r)} />
          : <div className="py-4 text-[12px] text-ink-muted">No open cases right now.</div>}
        breakdowns={<>
          <div className="grid items-start gap-4 lg:grid-cols-2 [&>*]:min-w-0">
            <DonutPanel
              title="What the cases are about"
              data={mergeByLabel(m?.issue_categories?.map((r) => ({ label: r.category || "Other", value: r.count, color: null })) ?? [])}
              picked={why?.kind === "category" ? why.label : null}
              onPick={(label) => setWhy(why?.kind === "category" && why.label === label ? null : { kind: "category", label, value: label })}
            >{why?.kind === "category" && whyCases}</DonutPanel>
            <DonutPanel
              title="How they were solved"
              data={m?.resolutions.map((r) => ({ label: r.method === "unset" ? "Not recorded" : resolutionLabel(r.method), value: r.count, color: r.method === "unset" ? "#c9cdc4" : null })) ?? []}
              picked={why?.kind === "resolution" ? why.label : null}
              onPick={(label) => {
                const method = m?.resolutions.find((r) => (r.method === "unset" ? "Not recorded" : resolutionLabel(r.method)) === label)?.method ?? "unset";
                setWhy(why?.kind === "resolution" && why.label === label ? null : { kind: "resolution", label, value: method });
              }}
            >{why?.kind === "resolution" && whyCases}</DonutPanel>
          </div>
          {s && s.csat_trend.length > 0 && (
            <OverviewPanel phone="closed" title="What customers scored us" note={satisfaction == null ? null : `${satisfaction.toFixed(2)} of 5 on average, last 13 weeks`} how={null}>
              <CsatTrend data={s.csat_trend} />
            </OverviewPanel>
          )}
        </>}
        repeats={<div className="grid items-start gap-4 lg:grid-cols-2 [&>*]:min-w-0">
          <RepeatList title="Items that came back twice or more" empty="No item came back twice in this period."
            rows={(m?.repeat_items ?? []).map((r) => ({ key: r.item_code, label: r.item_code, cases: r.cases, latest: r.latest, onClick: () => setDrill({ metric: "item_cases", title: `${r.item_code}: ${r.cases} cases`, extra: { item_code: r.item_code } }) }))} />
          <RepeatList title="Customers with two or more cases" empty="No customer opened two cases in this period."
            rows={(m?.repeat_customers ?? []).map((r, i) => ({ key: `${r.customer_name}-${i}`, label: r.customer_name, cases: r.cases, latest: r.latest, onClick: () => {
              const extra: Record<string, string> = { customer_name: r.customer_name };
              if (r.phone) extra.phone = r.phone;
              setDrill({ metric: "customer_cases", title: `${r.customer_name}: ${r.cases} cases`, extra });
            } }))} />
        </div>} />

      {drill && (
        <DrillPanel
          drill={drill}
          from={period.from}
          to={period.to}
          fq={fq}
          onClose={() => setDrill(null)}
        />
      )}
    </div>
  );
}

type Repeat = { key: string; label: string; cases: number; latest: string; onClick: () => void };
const REPEAT_FIGURES: Array<Figure<Repeat>> = [
  { k: "name", label: "Name", left: true, phone: "name", tone: () => "max-w-[260px] truncate font-semibold", cell: (r) => r.label },
  { k: "cases", label: "Cases", phone: "main", tone: () => "font-semibold text-err", cell: (r) => r.cases },
  { k: "latest", label: "Last case", phone: "line", cell: (r) => fmtDate(r.latest) },
];
function RepeatList({ title, empty, rows }: { title: string; empty: string; rows: Repeat[] }) {
  return (
    <OverviewPanel phone="closed" title={title} note={rows.length ? String(rows.length) : "None"} how={null}>
      <FigureTable rows={rows} figures={REPEAT_FIGURES} rowKey={(r) => r.key} onRow={(r) => r.onClick()} rowAction={null} sort={null} height={320} empty={empty} />
    </OverviewPanel>
  );
}


type DrillCase = {
  id: number;
  assr_no: string;
  customer_name: string | null;
  stage: string;
  priority: string | null;
  complained_date: string | null;
  deadline_at: string | null;
  issue_category: string | null;
  complaint_issue?: string | null;
  resolution_method?: string | null;
  creditor_code: string | null;
  creditor_name: string | null;
  age_days: number | null;
  is_breached: number;
};

function DrillPanel({
  drill,
  from,
  to,
  fq,
  onClose,
}: {
  drill: DrillState;
  from: string;
  to: string;
  fq: string;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [data, setData] = useState<{ cases: DrillCase[]; limited: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const extraKey = drill.extra
    ? Object.entries(drill.extra)
        .map(([k, v]) => `${k}=${v}`)
        .join("&")
    : "";

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);
    const params = new URLSearchParams({
      metric: drill.metric,
      from,
      to,
    });
    if (drill.extra) {
      for (const [k, v] of Object.entries(drill.extra)) params.set(k, v);
    }
    api
      .get<{ cases: DrillCase[]; limited: boolean }>(
        `/api/assr/metrics/drill?${params.toString()}${fq}`
      )
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((e: any) => {
        if (!cancelled) setErr(e?.message || "Failed to load");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [drill.metric, from, to, extraKey, fq]);

  const title = drill.title ?? DRILL_LABELS[drill.metric] ?? "Cases";
  const count = data?.cases.length ?? 0;

  return (
    <Panel
      open
      onClose={onClose}
      title={title}
      subtitle={loading ? "Loading…" : `${count} case${count === 1 ? "" : "s"}${data?.limited ? " (showing first 100)" : ""}`}
      width={560}
    >
      {loading ? (
        <ListSkeleton rows={6} />
      ) : err ? (
        <div className="rounded-md border border-err/40 bg-err/5 p-3 text-[12px] text-err">
          {err}
        </div>
      ) : !data || data.cases.length === 0 ? (
        <EmptyState compact message="No cases here." />
      ) : (
        <ul className="divide-y divide-border">
          {data.cases.map((cs) => (
            <li key={cs.id}>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate(`/assr/${cs.id}`);
                }}
                className="group flex w-full items-start gap-3 px-1 py-2.5 text-left transition-colors hover:bg-bg/60"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[12px] font-semibold text-ink">
                      {cs.assr_no}
                    </span>
                    {cs.is_breached === 1 && (
                      <span className="rounded bg-err/10 px-1.5 py-0.5 text-[11px] font-semibold text-err">
                        Overdue
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[12px] text-ink">
                    {cs.customer_name || "—"}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-ink-muted">
                    <span>{STAGE_FUNNEL_LABEL[cs.stage] ?? cs.stage}</span>
                    {cs.complained_date && (
                      <>
                        <span>·</span>
                        <span>{formatDate(cs.complained_date)}</span>
                      </>
                    )}
                    {cs.age_days != null && (
                      <>
                        <span>·</span>
                        <span>{daysOld(cs.age_days)} old</span>
                      </>
                    )}
                    {(cs.creditor_name || cs.creditor_code) && (
                      <>
                        <span>·</span>
                        <span className="truncate">{cs.creditor_name || cs.creditor_code}</span>
                      </>
                    )}
                  </div>
                </div>
                <ExternalLink
                  size={12}
                  className="mt-1 shrink-0 text-ink-muted opacity-0 transition-opacity group-hover:opacity-100"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}


function StageFunnel({ data, onStage }: { data: AssrSummaryV31["stage_funnel"]; onStage: (stage: string) => void }) {
  const byStage = new Map(data.map((d) => [d.stage, d]));
  const small = useSmallViewport();
  const rows = STAGE_FUNNEL_ORDER.map((stage) => ({ stage, label: STAGE_FUNNEL_LABEL[stage] ?? stage, total: byStage.get(stage)?.total ?? 0, late: byStage.get(stage)?.breached ?? 0 })).filter((r) => !small || r.total > 0);
  const max = Math.max(1, ...rows.filter((r) => r.stage !== "completed").map((r) => r.total));
  return (
    <div>
      <ul className="space-y-0.5">
        {rows.map((r) => {
          const done = r.stage === "completed";
          const lateShare = r.total > 0 ? (r.late / r.total) * 100 : 0;
          const body = (
            <>
              <span className="min-w-0 truncate text-[13px] font-semibold text-ink">{r.label}</span>
              <span className="order-3 col-span-2 h-2.5 overflow-hidden rounded-full bg-border/30 sm:order-none sm:col-span-1 sm:h-5 sm:rounded">
                <span className="flex h-full" style={{ width: `${Math.min(100, (r.total / max) * 100)}%` }}>
                  <span className="h-full bg-[#3f6b53]/75" style={{ width: `${100 - lateShare}%` }} />
                  <span className="h-full bg-err/75" style={{ width: `${lateShare}%` }} />
                </span>
              </span>
              <span className="text-right text-[13px] tabular-nums text-ink-secondary">
                <b className="text-ink">{r.total}</b>{done ? " done" : r.late > 0 ? <span className="font-semibold text-err"> · {r.late} overdue</span> : ""}
              </span>
            </>
          );
          const cls = "grid w-full grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1.5 rounded-md px-1.5 py-2 text-left sm:grid-cols-[150px_1fr_120px] sm:py-1";
          return <li key={r.stage}>{done || r.total === 0 ? <div className={cls}>{body}</div> : <button type="button" onClick={() => onStage(r.stage)} className={cn(cls, "hover:bg-surface-2/60 active:bg-surface-2")}>{body}</button>}</li>;
        })}
      </ul>
    </div>
  );
}


function CsatTrend({ data }: { data: AssrSummaryV31["csat_trend"] }) {
  const max = 5;
  const min = 1;
  const w = 100;
  const h = 60;
  const last13 = data.slice(-13);
  const xStep = last13.length > 1 ? w / (last13.length - 1) : 0;
  const points = last13.map((d, i) => {
    const y = h - ((d.avg_rating - min) / (max - min)) * h;
    return `${i * xStep},${isFinite(y) ? y : h}`;
  });
  const avg = last13.length
    ? last13.reduce((s, d) => s + d.avg_rating, 0) / last13.length
    : null;
  return (
    <div>
      <div className="mb-2 flex items-center gap-3 text-[11px] text-ink-muted">
        <span>Average <b className="text-ink">{avg != null ? avg.toFixed(2) : "—"}</b> of 5</span>
        <span>·</span>
        <span>{last13.length} {last13.length === 1 ? "week" : "weeks"}</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="h-32 w-full" preserveAspectRatio="none">
        <line x1={0} y1={h} x2={w} y2={h} stroke="currentColor" strokeOpacity={0.1} />
        <polyline
          points={points.join(" ")}
          fill="none"
          stroke="currentColor"
          strokeWidth={0.6}
          className="text-accent"
        />
        {last13.map((d, i) => {
          const y = h - ((d.avg_rating - min) / (max - min)) * h;
          return (
            <circle
              key={d.week}
              cx={i * xStep}
              cy={isFinite(y) ? y : h}
              r={0.8}
              className="fill-accent"
            >
              <title>{`${d.week}: ${d.avg_rating != null ? d.avg_rating.toFixed(2) : "—"} from ${d.n} ${d.n === 1 ? "answer" : "answers"}`}</title>
            </circle>
          );
        })}
      </svg>
      <div className="mt-1 flex justify-between text-[9px] font-mono text-ink-muted">
        {last13.length > 0 && (
          <>
            <span>{last13[0]?.week}</span>
            <span>{last13[last13.length - 1]?.week}</span>
          </>
        )}
      </div>
    </div>
  );
}
