import { assrStageLabel } from "../scm/shared/assr-stage-labels";
import { addDays, poDueDate } from "./mcp-brief";
import { rm } from "./mcp-quick";
import { daysBetween } from "./mcp-quick2";
import { fmtDate, fmtDateTime, fmtSen } from "../scm/shared/format";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as unknown[]).map(obj) : []);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : v === null || v === undefined ? "" : String(v));
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const enc = encodeURIComponent;

/**
 * Round 4d: the morning brief and urgent alerts. Every default lives here and is
 * shown read-only to admins on System > AI Connector.
 */
export const BRIEF_SETTINGS = {
  defaultTime: "08:00",
  catchUpMinutes: 180,
  batchPerRun: 8,
  runBudgetMs: 120_000,
} as const;

export type AlertThresholds = {
  soOverdueMinRm: number;
  poOverdueMinRm: number;
  newlyOverdueDays: number;
  slaNewlyPastHours: number;
  stockNegative: boolean;
  repeatAfterDays: number;
  maxLinesPerCheck: number;
  batchPerRun: number;
  runBudgetMs: number;
};

export const ALERT_THRESHOLDS: Readonly<AlertThresholds> = {
  soOverdueMinRm: 5000,
  poOverdueMinRm: 5000,
  newlyOverdueDays: 2,
  slaNewlyPastHours: 24,
  stockNegative: true,
  repeatAfterDays: 7,
  maxLinesPerCheck: 15,
  batchPerRun: 10,
  runBudgetMs: 120_000,
};

export type BriefDays = "weekdays" | "daily";
export type BriefPrefs = { briefEnabled: boolean; time: string; days: BriefDays; alertsEnabled: boolean };
export const DEFAULT_PREFS: BriefPrefs = { briefEnabled: false, time: BRIEF_SETTINGS.defaultTime, days: "weekdays", alertsEnabled: false };

const TIME_RE = /^([01]\d|2[0-3]):(00|15|30|45)$/;

/** The settings a person may save: a quarter-hour time in MYT, weekdays or every day, and the two switches. */
export function parseBriefPrefs(body: unknown, current: BriefPrefs): { ok: true; prefs: BriefPrefs } | { ok: false; error: string } {
  const b = obj(body);
  const next: BriefPrefs = { ...current };
  if ("briefEnabled" in b) {
    if (typeof b.briefEnabled !== "boolean") return { ok: false, error: "briefEnabled must be true or false" };
    next.briefEnabled = b.briefEnabled;
  }
  if ("alertsEnabled" in b) {
    if (typeof b.alertsEnabled !== "boolean") return { ok: false, error: "alertsEnabled must be true or false" };
    next.alertsEnabled = b.alertsEnabled;
  }
  if ("time" in b) {
    if (typeof b.time !== "string" || !TIME_RE.test(b.time)) return { ok: false, error: "time must be HH:MM on a quarter hour (00, 15, 30 or 45), Malaysia time" };
    next.time = b.time;
  }
  if ("days" in b) {
    if (b.days !== "weekdays" && b.days !== "daily") return { ok: false, error: "days must be weekdays or daily" };
    next.days = b.days;
  }
  return { ok: true, prefs: next };
}

/** Malaysia time (UTC+8, no daylight saving) for an instant: the day, minutes past midnight and weekday (0 = Sunday). */
export function mytClock(nowMs: number): { day: string; minutes: number; weekday: number } {
  const d = new Date(nowMs + 8 * 3600_000);
  return { day: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), weekday: d.getUTCDay() };
}

const minutesOf = (hhmm: string): number => {
  const m = TIME_RE.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 8 * 60;
};

/**
 * Is this person's brief due now? On, a sending day, at or after their time but
 * no more than catchUpMinutes late (a stalled cron never sends a "morning" brief
 * in the evening), and not already sent today.
 */
export function briefDue(sub: { prefs: BriefPrefs; lastBriefDay: string | null }, nowMs: number): boolean {
  if (!sub.prefs.briefEnabled) return false;
  const t = mytClock(nowMs);
  if (sub.prefs.days === "weekdays" && (t.weekday === 0 || t.weekday === 6)) return false;
  if (sub.lastBriefDay === t.day) return false;
  const at = minutesOf(sub.prefs.time);
  return t.minutes >= at && t.minutes < at + BRIEF_SETTINGS.catchUpMinutes;
}

/** The Monday brief carries the data-gaps list. */
export const isMondayMyt = (nowMs: number): boolean => mytClock(nowMs).weekday === 1;

const safePath = (u: string, origin: string): string | null => (u.startsWith(origin + "/") ? u.slice(origin.length) : null);

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const LABEL_KEYS = ["doc", "so", "po", "case", "item", "supplier", "customer", "employee", "title"];

export type BriefLine = { label: string; path: string | null; text: string; overdue: boolean };
export type BriefBlock = { title: string; count: number; extra: string; note: string; lines: BriefLine[]; listPath: string | null };
export type BriefContent = { today: string; items: number; waiting: { title: string; count: number }[]; sections: BriefBlock[]; gaps: BriefBlock[] | null; notes: string[] };

/** One brief / gap row: the document (with its ERP address) and its other plain facts. */
export function briefLine(row: Obj, origin: string): BriefLine {
  const labelKey = LABEL_KEYS.find((k) => str(row[k]));
  const text = Object.entries(row)
    .filter(([k, v]) => k !== labelKey && k !== "url" && k !== "overdue" && v !== null && v !== "" && (typeof v === "string" || typeof v === "number"))
    .map(([k, v]) => (typeof v === "number" && /rm$/i.test(k) ? fmtSen(Math.round(v * 100)) : typeof v === "string" && ISO_DAY.test(v) ? fmtDate(v) : String(v)))
    .join(", ");
  return { label: labelKey ? str(row[labelKey]) : "", path: safePath(str(row.url), origin), text, overdue: row.overdue === true };
}

function briefBlock(s: Obj, origin: string): BriefBlock {
  const overdue = num(s.overdue);
  const valueRm = num(s.valueRm);
  return {
    title: str(s.title),
    count: num(s.count),
    extra: [overdue ? `${overdue} overdue` : "", valueRm ? fmtSen(Math.round(valueRm * 100)) : ""].filter(Boolean).join(", "),
    note: str(s.note),
    lines: arr(s.top).map((r) => briefLine(r, origin)),
    listPath: safePath(str(s.url), origin),
  };
}

const plainList = (v: unknown): string[] => (Array.isArray(v) ? (v as unknown[]).map(str).filter(Boolean) : []);

/** The morning brief as the page shows it: waiting counts, each section's count and first rows, the data gaps, and what the person cannot see. */
export function briefContent(p: { today: string; brief: unknown; gaps: unknown | null; origin: string }): BriefContent {
  const b = obj(p.brief);
  const waiting = arr(b.waitingForYou)
    .map((w) => ({ title: str(w.title), count: num(w.count) }))
    .filter((w) => w.count > 0);
  const sections = arr(b.sections).map((s) => briefBlock(s, p.origin));
  const g = p.gaps === null ? null : obj(p.gaps);
  return {
    today: p.today,
    items: waiting.reduce((n, w) => n + w.count, 0) + sections.reduce((n, s) => n + s.count, 0),
    waiting,
    sections,
    gaps: g ? arr(g.gaps).map((s) => briefBlock(s, p.origin)) : null,
    notes: [...plainList(b.notAvailable), ...(g ? plainList(g.notAvailable) : [])],
  };
}

export type Notice = { title: string; body: string };

/** The in-app notice that says the brief is ready. */
export function briefNotice(today: string, items: number): Notice {
  return {
    title: `Your morning brief is ready, ${fmtDate(today)}`,
    body: `${items ? `${items} item(s) to look at.` : "Nothing due, overdue or waiting for you."} Open AI Connector in the menu to read it.`,
  };
}

export type Alert = { key: string; kind: "so_overdue" | "po_overdue" | "sla" | "stock_negative"; label: string; detail: string; url: string };

/** Open SOs that became overdue in the last `newlyOverdueDays` days and are worth at least soOverdueMinRm. Key: SO + its delivery date. */
export function soAlerts(rows: readonly Obj[], today: string, origin: string, t: AlertThresholds): Alert[] {
  const from = addDays(today, -t.newlyOverdueDays);
  return rows
    .filter((o) => !o.on_hold)
    .map((o) => ({ o, date: str(o.customer_delivery_date).slice(0, 10), valueRm: rm(o.local_total_sen) }))
    .filter((x) => x.date && x.date < today && x.date >= from && x.valueRm >= t.soOverdueMinRm)
    .map(({ o, date, valueRm }) => ({
      key: `so_overdue:${str(o.doc_no)}:${date}`,
      kind: "so_overdue" as const,
      label: str(o.doc_no),
      detail: `${str(o.debtor_name)}, delivery date ${fmtDate(date)} (${daysBetween(date, today) ?? 0} day(s) late), ${fmtSen(Math.round(valueRm * 100))}`,
      url: `${origin}/scm/sales-orders/${enc(str(o.doc_no))}`,
    }));
}

/** Outstanding POs whose supplier date passed in the last `newlyOverdueDays` days, worth at least poOverdueMinRm. Key: PO + its supplier date. */
export function poAlerts(rows: readonly Obj[], today: string, origin: string, t: AlertThresholds): Alert[] {
  const from = addDays(today, -t.newlyOverdueDays);
  return rows
    .filter((p) => !p.on_hold)
    .map((p) => ({ p, date: poDueDate(p), valueRm: rm(p.total_sen) }))
    .filter((x) => x.date && x.date < today && x.date >= from && x.valueRm >= t.poOverdueMinRm)
    .map(({ p, date, valueRm }) => ({
      key: `po_overdue:${str(p.id)}:${date}`,
      kind: "po_overdue" as const,
      label: str(p.po_number),
      detail: `${str(obj(p.supplier).name) || "(no supplier)"}, supplier date ${fmtDate(date)}, ${fmtSen(Math.round(valueRm * 100))}`,
      url: `${origin}/scm/purchase-orders/${enc(str(p.id))}`,
    }));
}

/** Open service cases whose deadline passed within the last slaNewlyPastHours. Key: case + its deadline. */
export function slaAlerts(drill: unknown, nowMs: number, origin: string, t: AlertThresholds): Alert[] {
  const since = nowMs - t.slaNewlyPastHours * 3600_000;
  return arr(obj(drill).cases)
    .map((c) => ({ c, at: Date.parse(str(c.deadline_at)) }))
    .filter((x) => Number.isFinite(x.at) && x.at <= nowMs && x.at > since)
    .map(({ c }) => ({
      key: `sla:${str(c.id)}:${str(c.deadline_at).slice(0, 16)}`,
      kind: "sla" as const,
      label: str(c.assr_no) || `#${str(c.id)}`,
      detail: `${str(c.customer_name)}, ${assrStageLabel(str(c.stage))}${str(c.priority) ? `, ${str(c.priority)}` : ""}, deadline ${fmtDateTime(str(c.deadline_at))}`,
      url: `${origin}/assr?focus=${enc(str(c.id))}`,
    }));
}

/** Items whose stock ledger is below zero. Key: the item code (repeats only after repeatAfterDays). */
export function stockAlerts(products: unknown, origin: string): Alert[] {
  return arr(obj(products).products)
    .filter((p) => num(p.total_qty) < 0)
    .map((p) => ({
      key: `stock_negative:${str(p.item_code)}`,
      kind: "stock_negative" as const,
      label: str(p.item_code),
      detail: `${str(p.product_name)}, on hand ${num(p.total_qty)}`,
      url: `${origin}/scm/inventory?search=${enc(str(p.item_code))}`,
    }));
}

/**
 * Debounce: drop alerts whose key was already told to this person within
 * repeatAfterDays (so never twice in one day), drop duplicate keys, keep at most
 * maxLinesPerCheck. `recentlySent` = this person's keys sent in that window.
 */
export function freshAlerts(candidates: readonly Alert[], recentlySent: ReadonlySet<string>, t: AlertThresholds): Alert[] {
  const seen = new Set<string>();
  const out: Alert[] = [];
  for (const a of candidates) {
    if (!a.key || recentlySent.has(a.key) || seen.has(a.key)) continue;
    seen.add(a.key);
    out.push(a);
  }
  return out.slice(0, t.maxLinesPerCheck);
}

/** First day (MYT) of the debounce window that ends today. */
export const debounceSince = (today: string, t: AlertThresholds): string => addDays(today, -(t.repeatAfterDays - 1));

const ALERT_WORDS: Record<Alert["kind"], { title: string; menu: string }> = {
  so_overdue: { title: "Sales order just became overdue", menu: "Sales Orders" },
  po_overdue: { title: "Purchase order passed the supplier date", menu: "Purchase Orders" },
  sla: { title: "Service case passed its deadline", menu: "Service Cases" },
  stock_negative: { title: "Stock below zero", menu: "Inventory" },
};

/** One urgent alert as its own in-app notice; the title names the item. */
export function alertNotice(a: Alert): Notice {
  const w = ALERT_WORDS[a.kind];
  return { title: `${w.title}: ${a.label}`, body: `${a.label}: ${a.detail}. Open ${w.menu} in the menu.` };
}
