// Project Overview (owner, 2026-10-17): one page for the whole project
// business — the period's P&L, the trend by month / quarter / year, where each
// ringgit of sales goes, the breakdowns, and every project with a click through
// to its page. Replaces the old Finances tabs: Finance lines live on each
// project, and the P&L by month / quarter / year is the trend here.
// Figures: keyed books when an event has them, otherwise its Sales Orders
// (projectOverviewModel.ts); every project row says which.
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, buildQueryKey } from "../../hooks/useQuery";
import { CacheStamp } from "../../components/CacheStamp";
import { useCacheRefresh, withFresh } from "../../lib/cacheStamp";
import { api } from "../../api/client";
import { formatCurrency, cn } from "../../lib/utils";
import { fmtDate, todayMY } from "../../../../shared/src/vendor/shared/format";
import { Panel, Td, Toggle, showPanel, useTableSort } from "../../components/scm-v2/OverviewKit";
import { FigureTable, type Figure } from "../../components/scm-v2/FigureTable";
import { PageFilters } from "../../components/scm-v2/PageFilters";
import { HeroFigure, HeroFigures, OverviewHero } from "../../components/scm-v2/OverviewHero";
import { useSmallViewport } from "../../hooks/useSmallViewport";
import { VenueRentPanel } from "./VenueRentPanel";
import { Columns, TONE, PALETTE } from "../../components/scm-v2/Charts";
import { useDashboardPeriod } from "../../components/scm-v2/DashboardPeriod";
import { DateRangeButton } from "../../components/DateRangeButton";
import { PROJECT_REPORT_RANGE_PRESETS, monthEnd, presetLabel, presetOf } from "../../lib/dateRangePresets";
import { ProjectOverviewTable } from "./ProjectOverviewTable";
import { ProjectDataGapsPanel, ProjectStuckPanel, ProjectsToDo, type BooksTab } from "./ProjectOverviewParts";
import { figuresOf, totalsOf, groupBy, drillOf, heldVsComing, isHeld, forecastShareOf, pctOf, projectCount, type OvProject, type Drill } from "./projectOverviewModel";
import { VIEW_PARAMS, readView, rememberOpenedFrom, takeScroll, writeView, type Dim, type OverviewView } from "./projectOverviewView";

type Part = "all" | "held" | "coming";
const PART_PARAM = "af_part";
const DIMS: Array<[Dim, string]> = [["brand", "Brand"], ["eventType", "Event type"], ["organizer", "Organizer"], ["venue", "Venue"], ["state", "State"]];
const money = formatCurrency;
const pctTxt = (x: number | null) => (x == null ? "—" : `${x.toFixed(1)}%`);
const stageWord = (b: string) => b.charAt(0).toUpperCase() + b.slice(1);
export function ProjectOverviewPage() {
  const navigate = useNavigate();
  const small = useSmallViewport();
  const [booksTab, setBooksTab] = useState<BooksTab>("daily");
  const today = todayMY();
  const [period, setPeriod] = useDashboardPeriod(today, "af_from", "af_to", [VIEW_PARAMS.pick, PART_PARAM]);
  /* "This month" is the WHOLE month (owner 2026-11-19: 下个礼拜的 project 没进来):
     an event booked for next week belongs to it and carries its forecast. The
     shared period reads "This month" as the 1st to today, so that one (and the
     empty-URL default) widens here to the month's last day. */
  const win = period.key === "month" ? { from: period.from, to: monthEnd(today) } : { from: period.from, to: period.to };
  const winPreset = presetOf(win, PROJECT_REPORT_RANGE_PRESETS, today);
  const winLabel = winPreset === "wholeMonth" ? `This month (${today.slice(0, 7)})` : winPreset ? presetLabel(winPreset) : period.label;
  const q = useQuery<{ projects: OvProject[]; cachedAt?: string }>("/api/projects/overview", () => api.get("/api/projects/overview"));
  const { refresh, refreshing } = useCacheRefresh();
  const onRefresh = () => void refresh([{ queryKey: buildQueryKey("/api/projects/overview"), load: () => api.get(withFresh("/api/projects/overview")) }]);
  /* Every other choice lives in the URL too (owner 2026-10-21): Back keeps
     them, the menu link (no parameters) starts on the defaults — this month,
     Newest, no filter, the trend on this year by month (projectOverviewView.ts). */
  const [params, setParams] = useSearchParams();
  const { brand, type, organizer, venue, state, stage, drill, dim, pick } = readView(params, today);
  const setView = (patch: Partial<OverviewView>) => setParams((prev) => writeView(prev, patch, today), { replace: true });
  const setDrill = (d: Drill) => setView({ drill: d });

  /* And the place you were looking at: kept, with this page's address, when a
     project is opened; the project's Back button returns to that address
     (projectBackTo) — browser Back does too — and the place is given back once
     the figures are on the page (owner 2026-10-21: 我点9月的project，按 back
     后又跳回10月，然后会跑回最上面). The page scrolls inside the app's <main>;
     the project table in its own box. */
  const location = useLocation();
  const rootRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const pageScroller = () => rootRef.current?.closest("main") ?? null;
  const here = `${location.pathname}${location.search}`;
  const openProject = (id: number) => {
    rememberOpenedFrom(id, here, { page: pageScroller()?.scrollTop ?? 0, table: tableRef.current?.scrollTop ?? 0, tableLeft: tableRef.current?.scrollLeft ?? 0 });
    navigate(`/projects/${id}`);
  };
  useEffect(() => {
    if (restored.current || !q.data) return;
    restored.current = true;
    const pos = takeScroll(here);
    if (!pos) return;
    requestAnimationFrame(() => {
      const page = pageScroller();
      if (page) page.scrollTop = pos.page;
      if (tableRef.current) { tableRef.current.scrollTop = pos.table; tableRef.current.scrollLeft = pos.tableLeft; }
    });
  }, [q.data, here]);

  const all = useMemo(() => (q.data?.projects ?? []).filter((p) =>
    (!brand || p.brand === brand) && (!type || p.eventType === type) && (!organizer || p.organizer === organizer)
    && (!venue || p.venue === venue) && (!state || p.state === state) && (!stage || p.stage === stage)), [q.data, brand, type, organizer, venue, state, stage]);
  const inPeriod = useMemo(() => all.filter((p) => !!p.startDate && p.startDate >= win.from && p.startDate <= win.to), [all, win.from, win.to]);
  const t = totalsOf(inPeriod);
  const split = heldVsComing(inPeriod, today);
  /* Clicking Held so far / Still to come in the hero narrows every panel below
     to that part; Projected total (the default) shows all (owner 2026-11-19). */
  const partParam = params.get(PART_PARAM);
  const part: Part = split && (partParam === "held" || partParam === "coming") ? partParam : "all";
  const setPart = (next: Part) => setParams((prev) => { const n = new URLSearchParams(prev); if (next === "all") n.delete(PART_PARAM); else n.set(PART_PARAM, next); return n; }, { replace: true });
  const shown = useMemo(() => (part === "all" ? inPeriod : inPeriod.filter((p) => (part === "held" ? isHeld(p, today) : !isHeld(p, today)))), [inPeriod, part, today]);
  const ts = part === "all" ? t : totalsOf(shown);
  const partLabel = part === "held" ? " · held so far" : part === "coming" ? " · still to come" : "";
  const groups = groupBy(shown, (p) => p[dim]);
  /* Click a Breakdown header to rank by it (owner 2026-10-23). */
  const gSort = useTableSort(groups, (g, k) =>
    k === "key" ? g.key : k === "projects" ? g.projects : k === "sales" ? g.sales : k === "gpPct" ? pctOf(g.gp, g.sales)
      : k === "rental" ? g.rental : k === "rentalPct" ? pctOf(g.rental, g.sales) : k === "cost" ? g.rental + g.otherCost : k === "np" ? g.np : pctOf(g.np, g.sales));
  /* A month that has not started is left off: a few early bookings drew a huge NP % (owner 2026-11-05) -
     unless the period picked reaches it, where its events carry their forecast (owner 2026-11-18). */
  const trendEnd = win.to > today ? win.to : today;
  const trend = drillOf(all, drill, today).filter((b) => b.from <= trendEnd);
  const toCome = trend.map((b) => totalsOf(all.filter((p) => !!p.startDate && !isHeld(p, today) && p.startDate >= b.from && p.startDate <= b.to)).sales);
  const anyToCome = toCome.some((v) => v !== 0);
  const crumbs: Array<[string, Drill]> = [["All years", { level: "years" }]];
  if (drill.level !== "years") {
    const year = drill.level === "weeks" ? Number(drill.month.slice(0, 4)) : drill.year;
    crumbs.push([String(year), drill.level === "yearMonths" ? drill : { level: "quarters", year }]);
    const quarter = drill.level === "months" ? drill.quarter : drill.level === "weeks" ? Math.ceil(Number(drill.month.slice(5, 7)) / 3) : null;
    if (quarter) crumbs.push([`Q${quarter}`, { level: "months", year, quarter }]);
    if (drill.level === "weeks") crumbs.push([drill.month, drill]);
  }
  const unit = drill.level === "years" ? "Year" : drill.level === "quarters" ? "Quarter" : drill.level === "months" || drill.level === "yearMonths" ? "Month" : "Week";
  const yearView = drill.level === "quarters" || drill.level === "yearMonths" ? drill.year : null;
  const openBucket = (b: (typeof trend)[number]) => { if (b.next) setDrill(b.next); else setPeriod(b.from, b.to); };
  /* The lines of the Financial Snapshot, each against sales (owner 2026-10-19). */
  const cogsLines: Array<[string, number, string]> = [
    ["COGS — Matt / Sofa", ts.cogsMattSofa, PALETTE[1]!], ["COGS — Bedframe", ts.cogsBedframe, "#c98a4b"], ["COGS — Accessories", ts.cogsAccessories, "#e0b184"],
    ...(Math.abs(ts.cogsFromSo) >= 1 ? [["COGS — order cost not on a line", ts.cogsFromSo, "#b07a3f"] as [string, number, string]] : []),
  ];
  const costLines: Array<[string, number, string]> = [
    ["Rental", ts.rental, PALETTE[2]!], ["Setup", ts.setup, PALETTE[5]!], ["Transport fee", ts.transportFee, PALETTE[8]!],
    ["Transport setup & dismantle", ts.transportSetup, "#7a9cc6"], ["Commission", ts.commission, PALETTE[3]!], ["Merchandise", ts.merchandise, PALETTE[7]!], ["Others costing", ts.other, "#c9cdc4"],
  ];
  const running = costLines.reduce((a, [, v]) => a + v, 0);
  const npMax = Math.max(1, ...groups.map((g) => Math.abs(g.np)));
  const listed = shown.filter((p) => !pick || (p[dim] || "—") === pick).map((p) => ({ p, f: figuresOf(p) }));
  const paidSen = shown.reduce((a, p) => a + p.collection.paidSen, 0);
  const orderedSen = shown.reduce((a, p) => a + p.collection.totalSen, 0);
  const options = (key: "brand" | "eventType" | "organizer" | "venue" | "state" | "stage") => [...new Set((q.data?.projects ?? []).map((p) => p[key]).filter((x): x is string => !!x))].sort().map((x) => [x, key === "stage" ? stageWord(x) : x] as const);
  const dimLabel = DIMS.find(([d]) => d === dim)?.[1] ?? "";
  type Bucket = { b: (typeof trend)[number]; come: number };
  const buckets: Bucket[] = trend.map((b, i) => ({ b, come: toCome[i] ?? 0 })).reverse();
  const bucketFigures: Array<Figure<Bucket>> = [
    { k: "when", label: unit, left: true, phone: "name", tone: () => "text-primary", cell: ({ b }) => <>{b.label}{b.next && !small ? " ›" : ""}</> },
    { k: "projects", label: "Projects", phone: "line", cell: ({ b }) => b.projects, say: ({ b }) => `${b.projects} ${b.projects === 1 ? "project" : "projects"}` },
    { k: "sales", label: "Sales", phone: "main", cell: ({ b }) => money(b.sales) },
    ...(anyToCome ? [{ k: "come", label: "To come", phone: "line", tone: () => "text-ink-muted", cell: ({ come }) => (come ? money(come) : "—"), say: ({ come }) => (come ? `${money(come)} of it still to come` : null) } satisfies Figure<Bucket>] : []),
    { k: "gp", label: "GP", phone: "off", cell: ({ b }) => money(b.gp) },
    { k: "gpPct", label: "GP %", phone: "line", cell: ({ b }) => pctTxt(pctOf(b.gp, b.sales)), say: ({ b }) => (b.sales ? `Gross profit ${pctTxt(pctOf(b.gp, b.sales))}` : null) },
    { k: "np", label: "NP", phone: "line", tone: ({ b }) => (b.np < 0 ? "text-err" : ""), cell: ({ b }) => money(b.np), say: ({ b }) => `Net profit ${money(b.np)}${b.sales ? ` (${pctTxt(pctOf(b.np, b.sales))})` : ""}` },
    { k: "npPct", label: "NP %", phone: "off", cell: ({ b }) => pctTxt(pctOf(b.np, b.sales)) },
  ];
  type Group = (typeof groups)[number];
  const groupFigures: Array<Figure<Group>> = [
    { k: "key", label: dimLabel, left: true, phone: "name", tone: () => "max-w-[220px] truncate", cell: (g) => g.key },
    { k: "projects", label: "Projects", phone: "line", cell: (g) => g.projects, say: (g) => `${g.projects} ${g.projects === 1 ? "project" : "projects"}` },
    { k: "sales", label: "Sales", phone: "main", cell: (g) => money(g.sales) },
    { k: "gpPct", label: "GP %", phone: "more", cell: (g) => pctTxt(pctOf(g.gp, g.sales)) },
    { k: "rental", label: "Rental", phone: "more", cell: (g) => money(g.rental) },
    { k: "rentalPct", label: "Rental %", phone: "more", tone: () => "text-ink-secondary", cell: (g) => pctTxt(pctOf(g.rental, g.sales)) },
    { k: "cost", label: "Event costs", phone: "more", cell: (g) => money(g.rental + g.otherCost) },
    { k: "np", label: "Net profit", phone: "line", tone: (g) => (g.np < 0 ? "font-semibold text-err" : "font-semibold text-synced"), cell: (g) => money(g.np), say: (g) => `Net profit ${money(g.np)}` },
    { k: "bar", label: " ", left: true, phone: "off", sortable: false, tone: () => "w-[18%]", cell: (g) => <div className="h-2 rounded-full bg-surface-2"><div className="h-2 rounded-full" style={{ width: `${(Math.abs(g.np) / npMax) * 100}%`, background: g.np < 0 ? TONE.bad : TONE.good }} /></div> },
    { k: "npPct", label: "NP %", phone: "line", cell: (g) => pctTxt(pctOf(g.np, g.sales)), say: (g) => (g.sales ? pctTxt(pctOf(g.np, g.sales)) : null) },
  ];
  const pickRow = (key: string) => { const next = pick === key && !small ? null : key; setView({ pick: next }); if (small) showPanel("projects"); };
  const costRow = ([l, v]: [string, number, string]) => (small && !v ? null : (
    <tr key={l} className={v ? "" : "text-ink-muted"}><Td left className="whitespace-normal pl-4 sm:pl-6">{l}</Td><Td>{money(v)}</Td><Td className="text-ink-muted">{pctTxt(pctOf(v, ts.sales))}</Td></tr>
  ));

  return (
    <div ref={rootRef} className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <DateRangeButton from={win.from} to={win.to} presets={PROJECT_REPORT_RANGE_PRESETS} today={today} label="Event dates"
          onChange={(f, to) => { if (f && to) setPeriod(f, to); }} />
        {/* Venue, state and stage too (owner 2026-11-01: every filter the page can take). */}
        <PageFilters onClear={() => setView({ brand: "", type: "", organizer: "", venue: "", state: "", stage: "" })} filters={[
          { label: "Brand", all: "All brands", value: brand, options: options("brand"), onChange: (v) => setView({ brand: v }) },
          { label: "Event type", all: "All event types", value: type, options: options("eventType"), onChange: (v) => setView({ type: v }) },
          { label: "Organizer", all: "All organizers", value: organizer, options: options("organizer"), onChange: (v) => setView({ organizer: v }) },
          { label: "Venue", all: "All venues", value: venue, options: options("venue"), onChange: (v) => setView({ venue: v }) },
          { label: "State", all: "All states", value: state, options: options("state"), onChange: (v) => setView({ state: v }) },
          { label: "Stage", all: "All stages", value: stage, options: options("stage"), onChange: (v) => setView({ stage: v }) },
        ]} />
        {q.loading && <span className="text-[11.5px] text-ink-muted">Loading…</span>}
        {q.data && <CacheStamp cachedAt={q.data.cachedAt} onRefresh={onRefresh} refreshing={refreshing} />}
      </div>
      {q.error && <div className="rounded-md border border-err/40 bg-err/5 px-3 py-2 text-[12.5px] text-err">Could not load: {q.error}</div>}

      <OverviewHero caption={`${winLabel}${partLabel} · ${ts.projects} ${ts.projects === 1 ? "project" : "projects"}`}>
        {/* The big figures follow the part picked below (owner 2026-11-19: 我点了 上面不会跳). */}
        <HeroFigures cols={4}>
          <HeroFigure label="Sales" value={money(ts.sales)} tone={null} onClick={null} sub={ts.split.sales.forecast + ts.split.sales.last_event !== 0 ? "with forecast" : ""} />
          <HeroFigure label="Net profit" value={money(ts.np)} sub={ts.sales > 0 ? `${pctTxt(pctOf(ts.np, ts.sales))} of sales` : "no sales yet"} tone={ts.np >= 0 ? "good" : "bad"} onClick={null} />
          <HeroFigure label="Gross profit" value={pctTxt(pctOf(ts.gp, ts.sales))} sub={money(ts.gp)} tone={ts.gp >= 0 ? "good" : "bad"} onClick={null} />
          <HeroFigure label="Collected" value={pctTxt(pctOf(paidSen, orderedSen))} sub={`${money(paidSen / 100)} of ${money(orderedSen / 100)}`} tone={null} onClick={null} />
        </HeroFigures>
        {split && <HeldComingRow held={split.held} coming={split.coming} total={t} today={today} part={part} onPart={setPart} />}
        {ts.estimated > 0 && <LayerSplitRow t={ts} />}
        {ts.noSales > 0 && <p className="mt-3 text-[12px] text-sidebar-ink/75">{ts.noSales} {ts.noSales === 1 ? "project has" : "projects have"} no sales yet.</p>}
      </OverviewHero>

      <ProjectsToDo onBooks={setBooksTab} />

      {/* minmax(0, ...): a wide table scrolls inside its panel instead of
          stretching the column past a phone screen (owner 2026-11-19). */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Panel phone="open" title="Trend" how={[
          `By the day an event starts. ${drill.level === "weeks" ? "Press a week to show its projects on the whole page." : "Press a year for its quarters or months, and a month for its weeks."}`,
          "Sales come from the Sales Orders opened for the event. An event without any, or one that ended before 2026/09/01 with figures typed by the team, uses the figures in its books.",
          ...(anyToCome ? ["To come: events that have not started or have no sales yet, by their forecast. A hatched bar or a dashed line is forecast."] : []),
        ]}
          right={<span className="flex flex-wrap items-center gap-1 text-[12.5px] sm:text-[12px]">{crumbs.map(([label, d], i) => (
            <span key={label} className="flex items-center gap-1">
              {i > 0 && <span className="text-ink-muted">›</span>}
              {i === crumbs.length - 1 ? <b className="text-ink">{label}</b> : <button type="button" className="min-h-[38px] px-1 font-semibold text-primary hover:underline sm:min-h-0 sm:px-0 sm:font-normal" onClick={() => setDrill(d)}>{label}</button>}
            </span>
          ))}
            {yearView != null && <Toggle value={drill.level === "quarters" ? "q" : "m"} options={[["m", "By month"], ["q", "By quarter"]]}
              onChange={(v) => setDrill(v === "q" ? { level: "quarters", year: yearView } : { level: "yearMonths", year: yearView })} />}
          </span>}>
          <Columns axes={!small} valueLabels={false} height={small ? 200 : 250} stacked={false} format={money} highlight={trend.findIndex((b) => today >= b.from && today <= b.to)}
            forecast={{ share: trend.map(forecastShareOf) }}
            labels={trend.map((b) => b.label)}
            series={[{ name: "Sales", color: PALETTE[0]! }, { name: "Gross profit", color: "#8fb3ae" }]}
            values={[trend.map((b) => b.sales), trend.map((b) => Math.max(0, b.gp))]}
            line={{ name: "Net profit %", color: PALETTE[1]!, values: trend.map((b) => pctOf(b.np, b.sales)), format: (x) => `${x.toFixed(1)}%` }} />
          <div className="mt-2">
            <FigureTable rows={small ? buckets.filter(({ b }) => b.projects > 0 || b.sales !== 0) : buckets} figures={bucketFigures} rowKey={({ b }) => b.key} onRow={({ b }) => openBucket(b)} rowAction={null} sort={null} first={6} empty="No event yet." />
          </div>
        </Panel>
        <Panel phone="closed" title="Where the sales go" note={ts.sales > 0 ? `Cost of goods ${pctTxt(pctOf(ts.cogs, ts.sales))} · rental ${pctTxt(pctOf(ts.rental, ts.sales))}` : null} how={["The lines of each event's Financial Snapshot, added up. The percentage is the share of sales.", ...(small ? [] : ["A grey line has nothing in this period."])]}>
          <RinggitBar sales={ts.sales} parts={[["COGS", ts.cogs, PALETTE[1]!], ...costLines.map(([l, v, c]) => [l, v, c] as [string, number, string]), ["Net profit", Math.max(0, ts.np), "#2f8a5b"]]} />
          <div className="mt-3" data-testid="ringgit-table">
          <table className="w-full border-collapse text-[12.5px] tabular-nums"><tbody>
            <tr className="font-semibold"><Td left>Sales</Td><Td>{money(ts.sales)}</Td><Td className="w-[64px] text-ink-muted">100.0%</Td></tr>
            {cogsLines.map(costRow)}
            <tr className="bg-surface-2/70 font-semibold"><Td left className="border-t border-border">Total COGS</Td><Td className="border-t border-border">{money(ts.cogs)}</Td><Td className="border-t border-border">{pctTxt(pctOf(ts.cogs, ts.sales))}</Td></tr>
            <tr className="bg-surface-2 font-bold"><Td left>Gross profit</Td><Td>{money(ts.gp)}</Td><Td>{pctTxt(pctOf(ts.gp, ts.sales))}</Td></tr>
            {ts.serviceRevenue !== 0 && costRow(["Service revenue", ts.serviceRevenue, ""])}
            {costLines.map(costRow)}
            <tr className="bg-surface-2/70 font-semibold"><Td left className="border-t border-border">Total cost</Td><Td className="border-t border-border">{money(running)}</Td><Td className="border-t border-border">{pctTxt(pctOf(running, ts.sales))}</Td></tr>
            <tr className="bg-primary-soft/60 font-bold"><Td left className="border-t-2 border-primary/50">Net profit</Td><Td className={cn("border-t-2 border-primary/50", ts.np < 0 ? "text-err" : "text-synced")}>{money(ts.np)}</Td><Td className="border-t-2 border-primary/50">{pctTxt(pctOf(ts.np, ts.sales))}</Td></tr>
          </tbody></table>
          </div>
        </Panel>
      </div>

      <Panel phone="closed" title={`Breakdown${partLabel}`} note={groups[0] && groups[0].sales > 0 ? `Most sales: ${groups[0].key}, ${money(groups[0].sales)}` : null} how={small ? null : ["Largest sales first. Press a heading to rank by it, press a row to list only its projects below."]}
        right={small
          ? <select aria-label="Break down by" value={dim} onChange={(e) => { const next = DIMS.find(([d]) => d === e.target.value); if (next) setView({ dim: next[0], pick: null }); }} className="min-h-[40px] rounded-md border border-border bg-surface px-2 text-[13px] text-ink">{DIMS.map(([d, l]) => <option key={d} value={d}>By {l.toLowerCase()}</option>)}</select>
          : <Toggle value={dim} options={DIMS} onChange={(v) => setView({ dim: v, pick: null })} />}>
        <FigureTable rows={gSort.sorted} figures={groupFigures} rowKey={(g) => g.key} onRow={(g) => pickRow(g.key)} rowAction="Show its projects" sort={{ state: gSort.sort, onSort: gSort.toggle }} height={420}
          rowClass={(g) => (pick === g.key ? "bg-primary-soft/50" : "")} empty="No projects in this period." />
      </Panel>

      {/* The project list first, the venue rent after it (owner 2026-10-25:
          把venue rent 和 project 倒反位置). */}
      <Panel id="projects" phone="open" title={`Projects${pick ? ` · ${pick}` : ""}${partLabel}`} note={`${projectCount(listed.map((r) => r.p))} projects`} how={["Amounts are in RM. Yellow: the last same event's result, until this one has its own. Teal: a forecast somebody typed."]}
        right={pick ? <button type="button" className="min-h-[38px] text-[12.5px] font-semibold text-primary hover:underline sm:min-h-0" onClick={() => setView({ pick: null })}>Show all</button> : undefined}>
        <div ref={tableRef}>
          <ProjectOverviewTable rows={listed} loading={q.loading} onOpen={openProject} />
        </div>
      </Panel>

      <VenueRentPanel projects={shown} periodLabel={`${winLabel}${partLabel}`} />

      <ProjectStuckPanel onOpen={openProject} />
      <ProjectDataGapsPanel tab={booksTab} onTab={setBooksTab} onOpen={openProject} />
    </div>
  );
}

/** A period that runs past today, in three plain figures (owner 2026-11-19):
 *  what has been held, what is still to come, and the projected total. */
function HeldComingRow({ held, coming, total, today, part, onPart }: { held: ReturnType<typeof totalsOf>; coming: ReturnType<typeof totalsOf>; total: ReturnType<typeof totalsOf>; today: string; part: Part; onPart: (p: Part) => void }) {
  const count = (x: number) => `${x} ${x === 1 ? "project" : "projects"}`;
  const cells: Array<[Part, string, string, ReturnType<typeof totalsOf>]> = [
    ["held", "Held so far", `${count(held.projects)} with real sales, by ${fmtDate(today)}`, held],
    ["coming", "Still to come", `${count(coming.projects)}, by forecast`, coming],
    ["all", "Projected total", "held + still to come", total],
  ];
  return (
    <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3" data-testid="held-coming">
      {cells.map(([key, label, sub, x]) => (
        <button type="button" key={key} onClick={() => onPart(key)} aria-pressed={part === key} title="Show only this part on the page"
          className={cn("rounded-lg px-3 py-2 text-left ring-1 transition-colors", part === key ? "bg-white/15 ring-accent-bright" : "bg-white/5 ring-transparent hover:bg-white/10")}>
          <span className="flex items-baseline justify-between gap-3 sm:block">
            <span className="block text-[12px] font-semibold text-sidebar-ink/75">{label}</span>
            <span className="block font-display text-[16px] font-bold tabular-nums sm:mt-0.5 sm:text-[17px]">{money(x.sales)}</span>
          </span>
          <span className="flex flex-wrap justify-between gap-x-3 text-[12px] tabular-nums sm:block">
            <span className="block text-sidebar-ink/80">Net profit <span className={x.np < 0 ? "text-[#f0a39b]" : "text-[#8fe0b5]"}>{money(x.np)}</span> · {pctTxt(pctOf(x.np, x.sales))}</span>
            <span className="block text-sidebar-ink/60">{sub}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** The period's totals cut in two (owner 2026-11-19: last event 就是 forecast
 *  来的): what is real, and what is forecast - typed, or the last same event's
 *  result standing in for one. */
function LayerSplitRow({ t }: { t: ReturnType<typeof totalsOf> }) {
  const rows: Array<[string, ReturnType<typeof totalsOf>["split"]["sales"]]> = [["Sales", t.split.sales], ["Total cost", t.split.cost], ["Net profit", t.split.net]];
  return (
    <div className="mt-4 overflow-x-auto rounded-lg bg-white/5 px-3 py-2" data-testid="layer-split">
      <div className="mb-1 text-[12px] text-sidebar-ink/75">{t.estimated} of {t.projects} projects include a forecast: typed, or the last same event&apos;s result</div>
      <table className="w-full border-collapse text-[12px] tabular-nums">
        <thead><tr className="text-left text-[10.5px] uppercase tracking-wider text-sidebar-ink/70">
          <th className="py-0.5 font-semibold"> </th><th className="py-0.5 text-right font-semibold">Actual</th><th className="py-0.5 text-right font-semibold">Forecast</th>
        </tr></thead>
        <tbody>{rows.map(([label, s]) => (
          <tr key={label}><td className="py-0.5 text-sidebar-ink/80">{label}</td><td className="py-0.5 text-right">{money(s.actual)}</td><td className="py-0.5 text-right">{money(s.forecast + s.last_event)}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/** Where the sales went, as one bar of shares (owner 2026-11-05): each cost and the net
 *  profit as its part of sales, the same lines as the table under it. */
function RinggitBar({ sales, parts }: { sales: number; parts: Array<[string, number, string]> }) {
  if (sales <= 0) return null;
  const shown = parts.filter(([, v]) => v > 0);
  return (
    <div>
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-surface-2" role="img" aria-label="Share of sales">
        {shown.map(([l, v, c]) => <div key={l} style={{ width: `${Math.min(100, (v / sales) * 100)}%`, background: c }} title={`${l}: ${pctTxt(pctOf(v, sales))}`} />)}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-muted">
        {shown.map(([l, v, c]) => <span key={l} className="inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm" style={{ background: c }} />{l} {pctTxt(pctOf(v, sales))}</span>)}
      </div>
    </div>
  );
}
