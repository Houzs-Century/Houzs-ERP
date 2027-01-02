import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { capability } from "../auth/capabilities";
import { AckTrendCard, AnnouncementBannerStack, TeamPendingCard } from "../components/AnnouncementDashboard";
import { Badge } from "../components/Badge";
import { CacheStamp } from "../components/CacheStamp";
import { DashboardPeriodPicker, useDashboardPeriod } from "../components/scm-v2/DashboardPeriod";
import { HeroFigure, HeroFigures, OverviewHero, type HeroTone } from "../components/scm-v2/OverviewHero";
import { Panel } from "../components/scm-v2/OverviewKit";
import { buildQueryKey, useQuery } from "../hooks/useQuery";
import { useSmallViewport } from "../hooks/useSmallViewport";
import { oldestCachedAt, useCacheRefresh, withFresh } from "../lib/cacheStamp";
import { cn, formatCurrency } from "../lib/utils";
import { fmtDate, fmtSen } from "../../../shared/src/vendor/shared/format";
import { projectWindow, totalsOf, type OvProject } from "./projects/projectOverviewModel";
import { ManagementWatch, type WatchInputs } from "./overview/ManagementWatch";
import { needsYou, type HomeList, type Why } from "./overview/needsYou";
import { useOnNewDay, useToday } from "../hooks/useToday";

function greeting(h: number): string {
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

const WHY: Record<Why, { dot: string; tone: "accent" | "warning" | "error" | "success"; label: string }> = {
  late: { dot: "bg-err", tone: "error", label: "Late" },
  approve: { dot: "bg-warning-text", tone: "warning", label: "Approve" },
  fix: { dot: "bg-warning-text", tone: "warning", label: "To fix" },
  standing: { dot: "bg-warning-text", tone: "warning", label: "Not moving" },
  todo: { dot: "bg-primary", tone: "accent", label: "To do" },
  soon: { dot: "bg-synced", tone: "success", label: "Soon" },
};

type Loaded<T> = { data?: T | null; error?: unknown };
type Reading = { value: string; sub: string; tone: HeroTone };
const reading = <T,>(q: Loaded<T>, read: (data: T) => Reading): Reading =>
  q.data ? read(q.data) : q.error ? { value: "—", sub: "Could not load", tone: null } : { value: "…", sub: "", tone: null };
const pct = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "—");
const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

export function Overview() {
  const { user, can, pageAccess } = useAuth();
  const navigate = useNavigate();
  const small = useSmallViewport();
  const [allOfList, setAllOfList] = useState(false);
  const seesCases = can("service_cases.read");
  const seesEvents = can("projects.read");
  const seesPurchasing = pageAccess("scm.procurement.po") !== "none";
  const seesDeliveries = pageAccess("scm.transportation.drivers") !== "none";
  const seesProfit = !!user?.project_finance_viewer && pageAccess("projects.finances") !== "none";
  const cohort = user?.position_policy?.cohort ?? null;
  const overseesTheBusiness = cohort ? cohort === "god" || cohort === "full" || capability(user, "org.salesDirector") : seesPurchasing || seesProfit;

  const home = useQuery<HomeList>("/api/inbox", () => api.get("/api/inbox"));
  const cases = useQuery<{ active_count: number; breach_count: number }>("/api/assr/summary",
    () => api.get("/api/assr/summary"), [], { enabled: seesCases });
  const events = useQuery<{ live_count: number; upcoming_30d: number }>("/api/projects/summary",
    () => api.get("/api/projects/summary"), [], { enabled: seesEvents });

  const today = useToday();
  const [period, setPeriod] = useDashboardPeriod(today, "from", "to", []);
  const pFrom = period.from; const pTo = period.to;
  const proc = useQuery<NonNullable<WatchInputs["procurement"]> & { total: { open: { sen: number } }; cachedAt?: string }>("/api/scm/procurement-overview#home",
    () => api.get(`/api/scm/procurement-overview?from=${pFrom}&to=${pTo}`), [pFrom, pTo], { enabled: seesPurchasing });
  const logi = useQuery<NonNullable<WatchInputs["logistic"]> & { runsToday: number | null; weeks: { doCount: number; current: boolean }[]; cachedAt?: string }>("/api/scm/logistic-overview",
    () => api.get("/api/scm/logistic-overview"), [], { enabled: seesDeliveries });
  const pnl = useQuery<{ projects: OvProject[]; cachedAt?: string }>("/api/projects/overview",
    () => api.get("/api/projects/overview"), [], { enabled: seesProfit });
  const gaps = useQuery<NonNullable<WatchInputs["projectGaps"]>>("/api/projects/data-gaps",
    () => api.get("/api/projects/data-gaps"), [], { enabled: seesProfit });

  useOnNewDay(today, () => { for (const q of [home, cases, events, logi, pnl, gaps]) if (q.data) q.reload(); });

  const { refresh, refreshing } = useCacheRefresh();
  const onRefresh = () => void refresh([
    ...(proc.data ? [{ queryKey: buildQueryKey("/api/scm/procurement-overview#home", [pFrom, pTo]), load: () => api.get(withFresh(`/api/scm/procurement-overview?from=${pFrom}&to=${pTo}`)) }] : []),
    ...(logi.data ? [{ queryKey: buildQueryKey("/api/scm/logistic-overview"), load: () => api.get(withFresh("/api/scm/logistic-overview")) }] : []),
    ...(pnl.data ? [{ queryKey: buildQueryKey("/api/projects/overview"), load: () => api.get(withFresh("/api/projects/overview")) }] : []),
  ]);
  const overviewsAt = oldestCachedAt([proc.data?.cachedAt, logi.data?.cachedAt, pnl.data?.cachedAt]);

  const checks = [
    { name: "deliveries", on: seesDeliveries, q: logi }, { name: "purchasing", on: seesPurchasing, q: proc },
    { name: "service cases", on: seesCases, q: cases }, { name: "event books", on: seesProfit, q: gaps },
  ].filter((x) => x.on && overseesTheBusiness);
  const watchInputs: WatchInputs = { logistic: logi.data ?? null, procurement: proc.data ?? null, service: cases.data ?? null, projectGaps: gaps.data ?? null };

  const win = projectWindow(period, today);
  const inPeriod = (d: { projects: OvProject[] }) => {
    const rows = d.projects.filter((x) => !!x.startDate && x.startDate >= win.from && x.startDate <= win.to);
    return { ...totalsOf(rows), coming: rows.some((x) => x.startDate! > today) ? " · includes events still to come" : "" };
  };
  const profitPage = `/projects?view=finances&af_from=${pFrom}&af_to=${pTo}`;
  const figures: Array<Reading & { label: string; to: string }> = [
    ...(seesProfit ? [
      { label: "Project sales", to: profitPage, ...reading(pnl, (d) => { const t = inPeriod(d); return { value: formatCurrency(t.sales), sub: `${many(t.projects, "project", "projects")}${t.sales > 0 ? ` · gross profit ${pct(t.gp, t.sales)}` : ""}${t.coming}`, tone: null }; }) },
      { label: "Project net profit", to: profitPage, ...reading(pnl, (d) => { const t = inPeriod(d); return { value: formatCurrency(t.np), sub: `${t.sales > 0 ? `${pct(t.np, t.sales)} of sales` : "no sales yet"}${t.coming}`, tone: t.np < 0 ? "bad" : "good" }; }) },
    ] : []),
    ...(seesPurchasing ? [{ label: "Ordered, not received", to: "/scm/procurement-overview", ...reading(proc, (d) => ({ value: fmtSen(d.total.open.sen), sub: `${many(d.total.open.lines, "PO line", "PO lines")} · ${d.total.open.late} late`, tone: null })) }] : []),
    ...(seesDeliveries ? [{ label: "Lorry trips today", to: "/scm/logistic-overview", ...reading(logi, (d) => ({ value: d.runsToday == null ? "—" : String(d.runsToday), sub: many(d.weeks.find((w) => w.current)?.doCount ?? 0, "delivery order this week", "delivery orders this week"), tone: null })) }] : []),
    ...(seesCases ? [{ label: "Open service cases", to: "/assr?view=metrics", ...reading(cases, (d) => ({ value: String(d.active_count), sub: d.breach_count > 0 ? `${d.breach_count} too long at one stage` : "none too long at one stage", tone: d.breach_count > 0 ? "bad" : null })) }] : []),
    ...(seesEvents ? [{ label: "Live events", to: "/projects?view=list", ...reading(events, (d) => ({ value: String(d.live_count), sub: `${d.upcoming_30d} start within 30 days`, tone: null })) }] : []),
  ];

  const now = new Date();
  const name = user?.name || user?.email?.split("@")[0] || "";
  const list = useMemo(() => (home.data ? needsYou(home.data) : []), [home.data]);
  const pressing = list.filter((x) => x.why !== "soon").length;
  const first = small ? 4 : 8;
  const shown = allOfList ? list : list.slice(0, first);
  const summary = home.data
    ? pressing > 0 ? `${many(pressing, "thing needs", "things need")} you` : home.data.incomplete ? "Part of your list could not be loaded" : "Nothing needs you right now"
    : home.error ? "Your list could not be loaded" : "";

  return (
    <div className="space-y-4">
      <OverviewHero caption={`${now.toLocaleDateString("en-GB", { weekday: "long" })}, ${fmtDate(now)}`}>
        <h1 className="mt-1 font-display text-[20px] font-semibold leading-tight sm:text-[26px]">{greeting(now.getHours())}, {name}</h1>
        {summary && <p className="mt-1 text-[14px] font-semibold text-sidebar-ink/90">{summary}</p>}
        {figures.length > 0 && (
          <div className="mt-3 border-t border-white/10 pt-1">
            <HeroFigures cols={figures.length > 5 ? 6 : figures.length === 5 ? 5 : figures.length === 4 ? 4 : 3}>
              {figures.map((f) => <HeroFigure key={f.label} label={f.label} value={f.value} sub={f.sub} tone={f.tone} onClick={() => navigate(f.to)} />)}
            </HeroFigures>
          </div>
        )}
      </OverviewHero>
      {(seesProfit || seesPurchasing) && <div className="flex flex-wrap items-center gap-2"><DashboardPeriodPicker period={period} today={today} onChange={setPeriod} /></div>}

      <AnnouncementBannerStack />

      <div className={cn("grid grid-cols-[minmax(0,1fr)] gap-4", checks.length > 0 && "xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] xl:items-start")}>
        <Panel phone="open" title="Needs you" note={home.data && list.length > 0 ? String(list.length) : null} how={null}>
          {home.error ? <Notice tone="bad" text="Your list could not be loaded. There may be work waiting for you." onRetry={home.reload} />
            : !home.data ? <Notice tone="quiet" text="Loading…" onRetry={null} />
            : (
              <>
                {home.data.incomplete && <Notice tone="bad" text="Part of this list could not be loaded, so something may be missing." onRetry={home.reload} />}
                {list.length === 0 && !home.data.incomplete && <Notice tone="quiet" text="Nothing needs you right now." onRetry={null} />}
                <ul className="divide-y divide-border-subtle">
                  {shown.map((item) => {
                    const why = WHY[item.why];
                    return (
                      <li key={`${item.type}-${item.id}`}>
                        <button type="button" onClick={() => navigate(item.link)} className="group flex min-h-[52px] w-full items-center gap-3 py-2 text-left">
                          <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", why.dot)} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[14px] font-semibold text-ink group-hover:text-primary sm:text-[13.5px]">{item.title}</span>
                            <span className="line-clamp-2 text-[12.5px] text-ink-secondary sm:text-[12px]">{item.subtitle}</span>
                          </span>
                          <Badge tone={why.tone} variant="soft">{why.label}</Badge>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {list.length > first && (
                  <button type="button" onClick={() => setAllOfList((x) => !x)} className="mt-1 min-h-[40px] text-[13px] font-semibold text-primary hover:underline sm:text-[12.5px]">
                    {allOfList ? "Show fewer" : `Show all ${list.length}`}
                  </button>
                )}
              </>
            )}
        </Panel>

        {checks.length > 0 && (
          <ManagementWatch inputs={watchInputs} loading={checks.some((x) => x.q.loading && !x.q.data)}
            failed={checks.filter((x) => x.q.error && !x.q.data).map((x) => x.name)}
            onRetry={() => checks.forEach((x) => { if (x.q.error) x.q.reload(); })}
            stamp={(proc.data || logi.data || pnl.data) ? <CacheStamp cachedAt={overviewsAt} onRefresh={onRefresh} refreshing={refreshing} /> : null} />
        )}
      </div>

      <div className="grid gap-3.5 lg:grid-cols-2">
        <TeamPendingCard />
        <AckTrendCard />
      </div>
    </div>
  );
}

function Notice({ tone, text, onRetry }: { tone: "bad" | "quiet"; text: string; onRetry: (() => void) | null }) {
  return (
    <p role={tone === "bad" ? "alert" : undefined} className={cn("py-3 text-[13px]", tone === "bad" ? "text-err" : "text-ink-secondary")}>
      {text}{onRetry && <button type="button" onClick={onRetry} className="ml-2 min-h-[40px] font-semibold text-primary underline sm:min-h-0">Try again</button>}
    </p>
  );
}
