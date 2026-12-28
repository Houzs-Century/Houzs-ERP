// Project Overview, the bottom lists (owner, 2026-10-17): live events behind
// schedule by checklist step, and finished events whose books are incomplete.
import { Panel, StepTabs, showPanel } from "../../components/scm-v2/OverviewKit";
import { FigureTable, type Figure } from "../../components/scm-v2/FigureTable";
import { Tile } from "../../components/scm-v2/Charts";
import { useSmallViewport } from "../../hooks/useSmallViewport";
import { fmtDate, fmtDayMonth } from "../../../../shared/src/vendor/shared/format";
import { useState } from "react";
import { formatCurrency } from "../../lib/utils";
import { PROJECT_STAGES, projectStage, setupArrangedOf, driverKeyedOf } from "./projectStage";
import { useQuery } from "../../hooks/useQuery";
import { useAuth } from "../../auth/AuthContext";
import { canSaveSalesReport } from "../../auth/salesAccess";
import { BillRefFix } from "./BillRefFix";
import { BooksGapButton, type BooksGap } from "./BooksGapButton";
import { api } from "../../api/client";

// Money reads like AutoCount everywhere: "RM 15,000.00" (owner 2026-09-15).
const money = formatCurrency;

interface GapRow { id: number; code: string; name: string; brand: string | null; endDate: string; income: number; cost: number; soSen: number }
interface DataGaps {
  from: string; to: string; ended: number;
  noSales: { count: number; costBooked: number; soSen: number; rows: GapRow[] };
  noCogs: { count: number; salesAffected: number; rows: GapRow[] };
  noCommission: { count: number; salesAffected: number; rows: GapRow[] };
  byMonth: Array<{ month: string; ended: number; withSales: number }>;
}

/* What makes an event's P&L read wrong (owner 2026-10-20), three problems:
   Sales Orders not daily (per bill of the chat sales report: not opened, or
   opened under another event and to be moved), Rental (none keyed, or keyed
   with no sales against it), and No chat sales report (per event). */
interface ProblemBill { ref: string; amountSen: number; salesperson: string | null; problem: "not_opened" | "other_event"; soDocNo: string | null; otherEvent: string | null }
interface BookRow {
  sizeSqm: number | null;
  waived: BooksGap[];
  id: number; code: string; name: string; brand: string | null; endDate: string; soSen: number; soDocs: string[];
  hasReport: boolean; reportBills: number; problemBills: ProblemBill[];
  rental: number;
}
export type BooksTab = "daily" | "nocogs" | "rental" | "report" | "size";
interface SoNoCogs { docNo: string; projectId: number; event: string; code: string; startDate: string; endDate: string; amountSen: number; items: string[] }
interface NotDailyEvent { id: number; code: string; name: string; startDate: string; endDate: string; reportBills: number; bills: ProblemBill[] }

type Gaps = DataGaps & { books: BookRow[]; notDaily: NotDailyEvent[]; soNoCogs: SoNoCogs[]; recentFrom: string };
const GAPS = "/api/projects/data-gaps";
const useGaps = () => useQuery<Gaps>(GAPS, () => api.get(GAPS));
const BOOKS = "books-not-complete";
const STAGES = "events-by-stage";
const sen = (x: number) => money(x / 100);
const waived = (r: BookRow, gap: BooksGap) => r.waived.includes(gap);
const rentalGap = (r: BookRow) => !(r.rental > 0) || !(r.soSen > 0);
const from = (start: string, end: string) => `${fmtDayMonth(start)}${end && end !== start ? ` – ${fmtDayMonth(end)}` : ""}`;

type Bill = { r: NotDailyEvent; b: ProblemBill; first: boolean };
type NoCost = { o: SoNoCogs; first: boolean };

/** What somebody has to put right, first on the page; a press opens its list further down. */
export function ProjectsToDo({ onBooks }: { onBooks: (tab: BooksTab) => void }) {
  const tasks = useLiveEvents();
  const gaps = useGaps();
  const behind = tasks.data?.events.filter((e) => (e.late[0]?.daysOver ?? 0) > 0).length ?? 0;
  const bills = gaps.data?.notDaily.flatMap((r) => r.bills) ?? [];
  const noCost = gaps.data?.soNoCogs ?? [];
  const rental = gaps.data?.books.filter((r) => rentalGap(r) && !waived(r, "rental")).length ?? 0;
  const books = (tab: BooksTab) => () => { onBooks(tab); showPanel(BOOKS); };
  const rows: Array<[string, number, string, () => void, "bad" | "warn"]> = [
    ["Events behind schedule", behind, "a task is past its date", () => showPanel(STAGES), "bad"],
    ["Bills not opened as Sales Orders", bills.length, sen(bills.reduce((a, x) => a + x.amountSen, 0)), books("daily"), "bad"],
    ["Sales Orders without a cost", noCost.length, "profit looks too high", books("nocogs"), "warn"],
    ["Events without rental or sales", rental, "their profit is wrong", books("rental"), "warn"],
  ];
  const shown = rows.filter(([, count]) => count > 0);
  if (shown.length === 0) return null;
  return (
    <section>
      <h2 className="mb-2 text-[14px] font-semibold text-ink">To do now</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {shown.map(([label, count, note, open, tone]) => <Tile key={label} label={label} value={String(count)} note={note} tone={tone} trend={null} onClick={open} />)}
      </div>
    </section>
  );
}

/** Finished events and what still makes their P&L wrong. */
export function ProjectDataGapsPanel({ tab, onTab, onOpen }: { tab: BooksTab; onTab: (tab: BooksTab) => void; onOpen: (id: number) => void }) {
  const q = useGaps();
  const small = useSmallViewport();
  const [showRemoved, setShowRemoved] = useState(false);
  const { user } = useAuth();
  const canFix = canSaveSalesReport(user);
  const g = q.data;
  if (q.error) return <div className="mb-4 rounded-md border border-err/40 bg-err/5 px-3 py-2 text-[12.5px] text-err">Could not check the event books: {q.error}</div>;
  if (!g) return null;
  const bills: Bill[] = g.notDaily.flatMap((r) => r.bills.map((b, i) => ({ r, b, first: i === 0 })));
  const noCost: NoCost[] = g.soNoCogs.map((o, i) => ({ o, first: i === 0 || g.soNoCogs[i - 1]!.projectId !== o.projectId }));
  const missing: Record<BooksGap, BookRow[]> = {
    rental: g.books.filter(rentalGap),
    report: g.books.filter((r) => !r.hasReport),
    size: g.books.filter((r) => !((r.sizeSqm ?? 0) > 0)),
  };
  const left = (gap: BooksGap) => missing[gap].filter((r) => !waived(r, gap));
  const here = tab === "rental" || tab === "report" || tab === "size" ? tab : null;
  const removedHere = here ? missing[here].length - left(here).length : 0;
  /* One line per row (owner 2026-10-20: "不需要两排"): the event's name, its code on hover. */
  const eventName = (r: { name: string; code: string }) => <span className="text-primary" title={r.code}>{r.name}</span>;
  const eventTone = () => "max-w-[320px] truncate";
  const billFigures: Array<Figure<Bill>> = [
    { k: "event", label: "Event", left: true, phone: "name", tone: eventTone, cell: ({ r, first }) => (first ? eventName(r) : ""), plain: ({ r }) => r.name },
    { k: "dates", label: "Dates", phone: "off", cell: ({ r, first }) => (first ? from(r.startDate, r.endDate) : "") },
    { k: "bill", label: "Bill", left: true, phone: "line", cell: ({ r, b }) => <span className="whitespace-nowrap font-mono">{b.ref}{canFix && !small && <BillRefFix projectId={r.id} from={b.ref} onSaved={() => q.reload()} />}</span>, say: ({ b }) => `Bill ${b.ref}` },
    { k: "amount", label: "Amount", phone: "main", cell: ({ b }) => sen(b.amountSen) },
    { k: "who", label: "Salesperson", left: true, phone: "line", cell: ({ b }) => b.salesperson ?? "—", say: ({ b }) => b.salesperson },
    { k: "problem", label: "Problem", left: true, phone: "line", tone: ({ b }) => (b.problem === "not_opened" ? "font-semibold text-err" : "text-warning-text"),
      cell: ({ b }) => (b.problem === "not_opened" ? "Not opened as a Sales Order" : <>Opened under another event: <span className="font-mono">{b.soDocNo}</span> is under {b.otherEvent}. Move it.</>) ,
      say: ({ b }) => (b.problem === "not_opened" ? "Not opened as a Sales Order" : `${b.soDocNo} is under ${b.otherEvent}: move it`) },
    ...(canFix && small ? [{ k: "fix", label: "Bill number on the report", phone: "more", wide: true, cell: ({ r, b }) => <span className="inline-flex min-h-[40px] items-center gap-2 font-mono">{b.ref}<BillRefFix projectId={r.id} from={b.ref} onSaved={() => q.reload()} /></span> } satisfies Figure<Bill>] : []),
  ];
  const noCostFigures: Array<Figure<NoCost>> = [
    { k: "event", label: "Event", left: true, phone: "line", tone: eventTone, cell: ({ o, first }) => (first ? eventName({ name: o.event, code: o.code }) : ""), say: ({ o }) => o.event },
    { k: "dates", label: "Dates", phone: "off", cell: ({ o, first }) => (first ? from(o.startDate, o.endDate) : "") },
    { k: "doc", label: "Sales Order", left: true, phone: "name", tone: () => "font-mono", cell: ({ o }) => o.docNo },
    { k: "amount", label: "Amount", phone: "main", cell: ({ o }) => sen(o.amountSen) },
    { k: "items", label: "Items without a cost", left: true, phone: "line", tone: () => "max-w-[360px] truncate text-err", cell: ({ o }) => <span title={o.items.join(", ")}>{o.items.join(", ")}</span>, say: ({ o }) => `No cost: ${o.items.join(", ")}` },
  ];
  const ended: Figure<BookRow> = { k: "ended", label: "Ended", phone: "line", cell: (r) => fmtDate(r.endDate), say: (r) => `Ended ${fmtDate(r.endDate)}` };
  const event: Figure<BookRow> = { k: "event", label: "Event", left: true, phone: "name", tone: eventTone, cell: eventName, plain: (r) => r.name };
  const remove = (gap: BooksGap): Array<Figure<BookRow>> => (canFix ? [{ k: "remove", label: "", phone: "more", wide: true, cell: (r) => <BooksGapButton key={String(waived(r, gap))} projectId={r.id} gap={gap} waived={waived(r, gap)} onSaved={() => q.reload()} /> }] : []);
  const sales: Figure<BookRow> = { k: "sales", label: "Sales Orders", phone: "line", tone: (r) => (r.soSen > 0 ? "" : "font-semibold text-err"), cell: (r) => sen(r.soSen), say: (r) => (r.soSen > 0 ? `Sales Orders ${sen(r.soSen)}` : null) };
  const gapFigures: Record<BooksGap, Array<Figure<BookRow>>> = {
    rental: [event, ended,
      /* A rental below zero shows its figure, never "missing" (owner 2026-10-22: 下面写missing，但是上面是有amount的). */
      { k: "rental", label: "Rental", phone: "main", tone: (r) => (r.rental > 0 ? "" : "font-semibold text-err"), cell: (r) => (r.rental !== 0 && Number.isFinite(r.rental) ? money(r.rental) : "missing") },
      sales,
      { k: "problem", label: "Problem", left: true, phone: "line", tone: () => "text-err", cell: (r) => (r.rental < 0 ? "Rental below zero" : !(r.rental > 0) ? "No rental typed" : "Rental typed, no sales"), say: (r) => (r.rental < 0 ? "Rental below zero" : !(r.rental > 0) ? "No rental typed" : "No sales") },
      ...remove("rental")],
    report: [event, ended, { ...sales, phone: "main", say: undefined }, ...remove("report")],
    size: [event, ended, { k: "rental", label: "Rental", phone: "main", cell: (r) => (r.rental > 0 ? money(r.rental) : "—") }, ...remove("size")],
  };
  const none: Record<BooksGap, string> = { rental: "Every finished event has its rental and sales.", report: "Every finished event has a chat sales report.", size: "Every finished event has a booth size." };
  const open = left("rental").length + left("report").length + left("size").length + bills.length + g.soNoCogs.length;
  const count = (n: number): [number, number] => [n, 0];
  return (
    <Panel id={BOOKS} phone="closed" title="Books not complete" note={open ? `${open} to put right` : "Nothing to put right"} how={[
      `Events that ended from ${fmtDate(g.from)} to ${fmtDate(g.to)} (${g.books.length} events). While these are open, the profit above reads wrong.`,
      `Sales Orders not daily: a bill in the event chat's sales report that is not a Sales Order under this event. Every event since ${fmtDate(g.recentFrom)} is checked, running ones too.`,
      "Sales: the Sales Orders opened at the event.",
    ]}>
      <StepTabs value={tab} onChange={(v) => onTab(v as BooksTab)}
        tabs={[["daily", "Sales Orders not daily", ...count(bills.length)], ["nocogs", "Sales Orders without a cost", ...count(g.soNoCogs.length)], ["rental", "Rental missing or no sales", ...count(left("rental").length)], ["report", "No chat sales report", ...count(left("report").length)], ["size", "No booth size", ...count(left("size").length)]] as Array<[string, string, number, number]>} />
      {tab === "daily" && <FigureTable rows={bills} figures={billFigures} rowKey={({ r, b }, i) => `${r.id}-${b.ref}-${i}`} onRow={({ r }) => onOpen(r.id)} rowAction="Open the event" sort={null} height={460} rowClass={({ first }) => (first ? "border-t border-border" : "")} empty="Every reported bill is opened under its event." />}
      {tab === "nocogs" && <FigureTable rows={noCost} figures={noCostFigures} rowKey={({ o }) => o.docNo} onRow={({ o }) => onOpen(o.projectId)} rowAction="Open the event" sort={null} height={460} rowClass={({ first }) => (first ? "border-t border-border" : "")} empty="Every order line of these events carries a cost." />}
      {here && <FigureTable key={here} rows={showRemoved ? missing[here] : left(here)} figures={gapFigures[here]} rowKey={(r) => String(r.id)} onRow={(r) => onOpen(r.id)} rowAction="Open the event" sort={null} height={460} empty={none[here]} />}
      {removedHere > 0 && <button type="button" className="mt-1 min-h-[40px] text-[12.5px] font-semibold text-primary hover:underline sm:min-h-0" onClick={() => setShowRemoved((v) => !v)}>{showRemoved ? "Hide removed" : `Show removed (${removedHere})`}</button>}
    </Panel>
  );
}

interface LiveEvent {
  projectId: number; project: string; brand: string | null; start: string | null; end: string | null;
  setupCrew: string | null; setupStartAt: string | null;
  items: Array<{ title: string; status: string; review_status: string | null; due: string | null }>;
  pending: number; late: Array<{ title: string; role: string | null; due: string; daysOver: number }>;
}

type LiveEvents = { today: string; events: LiveEvent[] };
const TASKS = "/api/projects/overview/tasks";
const useLiveEvents = () => useQuery<LiveEvents>(TASKS, () => api.get(TASKS));
const daysTxt = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** Every live event by its project stage (owner 2026-10-17), the same 9-step
 *  tracker as the project page: the stage it is at, its deadline (event start
 *  + the stage's T-offset), how late, and its checklist tasks past due. */
export function ProjectStuckPanel({ onOpen }: { onOpen: (id: number) => void }) {
  const small = useSmallViewport();
  const q = useLiveEvents();
  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const d = q.data;
  if (q.error) return <div className="rounded-md border border-err/40 bg-err/5 px-3 py-2 text-[12.5px] text-err">Could not load the event tasks: {q.error}</div>;
  if (!d) return null;
  /* Late is the checklist SLA (owner 2026-10-19): each task's own due date —
     event start + the days set on it in the template — not the tracker's
     fixed T-offsets. Days late = the task furthest past its date. */
  const rows = d.events.map((e) => {
    const st = projectStage(e.items, setupArrangedOf(e.setupCrew, e.setupStartAt), driverKeyedOf(e.setupCrew), e.start, d.today);
    const mapped = e.items.filter((i) => (PROJECT_STAGES[st.currentIdx]?.titles ?? []).includes(i.title) && i.due);
    const stageDue = mapped.length ? mapped.map((i) => i.due as string).sort().at(-1) as string : st.deadline;
    return { e, st, stageDue, late: e.late[0]?.daysOver ?? 0 };
  }).sort((a, b) => b.late - a.late || String(a.e.start).localeCompare(String(b.e.start)));
  type Row = (typeof rows)[number];
  const behind = rows.filter((r) => r.late > 0);
  const s = search.trim().toLowerCase();
  const shown = rows.filter((r) => (tab === "all" || (tab === "behind" ? r.late > 0 : String(r.st.currentIdx) === tab))
    && (!s || r.e.project.toLowerCase().includes(s) || r.e.late.some((t) => t.title.toLowerCase().includes(s))));
  const stageLate = (r: Row) => !r.st.allDone && !!r.stageDue && r.stageDue < d.today;
  const figures: Array<Figure<Row>> = [
    { k: "event", label: "Event", left: true, phone: "name", tone: () => "max-w-[300px] truncate text-primary", cell: ({ e }) => <span title={e.project}>{e.project}</span>, plain: ({ e }) => <span className="text-ink">{e.project}</span> },
    { k: "start", label: "Starts", phone: "line", cell: ({ e }) => fmtDate(e.start), say: ({ e }) => (e.start ? `Starts ${fmtDate(e.start)}` : null) },
    { k: "stage", label: "Stage", left: true, phone: "line", tone: (r) => (stageLate(r) ? "font-semibold text-err" : r.st.allDone ? "text-synced" : ""), cell: ({ st }) => PROJECT_STAGES[st.currentIdx]?.label, say: ({ st }) => PROJECT_STAGES[st.currentIdx]?.label },
    { k: "due", label: "Stage due", phone: "more", tone: (r) => (stageLate(r) ? "text-err" : ""), cell: ({ st, stageDue }) => (st.allDone ? "—" : fmtDate(stageDue)) },
    { k: "steps", label: "Steps done", phone: "more", cell: ({ st }) => `${st.allDone ? st.lastIdx : st.currentIdx} of ${st.lastIdx}` },
    { k: "tasks", label: "Tasks past due", left: true, phone: "more", wide: true, tone: () => "max-w-[340px] truncate text-ink-secondary",
      cell: ({ e }) => (e.late.length === 0 ? "—" : small
        ? <ul className="space-y-1 whitespace-normal">{e.late.map((t) => <li key={t.title}>{t.title} <span className="text-err">· {daysTxt(t.daysOver)} late</span></li>)}</ul>
        : <span title={e.late.map((t) => `${t.title}: ${daysTxt(t.daysOver)} late`).join("\n")}>{e.late[0]!.title}{e.late.length > 1 && <span className="text-ink-muted"> and {e.late.length - 1} more</span>}</span>) },
    { k: "late", label: "Late", phone: "main", tone: ({ late }) => (late === 0 ? "text-synced" : "font-semibold text-err"), cell: ({ late }) => (late === 0 ? "On time" : daysTxt(late)), plain: ({ late }) => (late === 0 ? "On time" : `${daysTxt(late)} late`) },
  ];
  return (
    <Panel id={STAGES} phone="closed" title="Events by stage" note={`${rows.length} events · ${behind.length ? `${behind.length} behind schedule` : "all on time"}`} how={[
      "Every event that is not cancelled and did not end more than 30 days ago, the latest first. The stage is the one on the project's own page.",
      "Late: a task on the event's checklist is past its date (the event's start and the days set for that task). The red number on a tab is how many of its events are late.",
    ]}
      right={<input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search event or task" aria-label="Search event or task" className="min-h-[40px] w-full rounded-md border border-border bg-surface px-3 text-[13px] sm:h-8 sm:min-h-0 sm:w-56 sm:px-2 sm:text-[12.5px]" />}>
      <StepTabs tabs={[["all", "All", rows.length, behind.length] as [string, string, number, number], ["behind", "Behind schedule", behind.length, 0] as [string, string, number, number],
        ...PROJECT_STAGES.map((st, i) => [String(i), st.label, rows.filter((r) => r.st.currentIdx === i).length, rows.filter((r) => r.st.currentIdx === i && r.late > 0).length] as [string, string, number, number]).filter(([, , n]) => !small || n > 0)]}
        value={tab} onChange={setTab} />
      <FigureTable rows={shown} figures={figures} rowKey={({ e }) => String(e.projectId)} onRow={({ e }) => onOpen(e.projectId)} rowAction="Open the event" sort={null} height={520} empty="No event here." />
    </Panel>
  );
}
