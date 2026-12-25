/**
 * Alerts to the person responsible for a document (as Hookka PR D). Pure: no database, no network.
 * mcp-alerts-store.ts loads the items and the ledger; mcp-alerts-run.ts runs it once a day as each person.
 * Each type is switched on by the AI Connector admin (default off); each person may turn a type off for themselves.
 * Delivery is the in-app bell (postPersonalNotice) and the my_alerts tool only: never email or WhatsApp.
 */

export type AlertType = "so_overdue" | "po_late" | "ar_unpaid" | "svc_overdue";

export type AlertTypeDef = {
  key: AlertType;
  name: string;
  to: string;
  module: string;
};

export const ALERT_TYPES: readonly AlertTypeDef[] = [
  { key: "so_overdue", name: "Sales orders past the delivery date", to: "the salesperson", module: "Sales orders" },
  { key: "po_late", name: "Purchase orders late from the supplier", to: "the person who raised the PO", module: "Purchase orders" },
  { key: "ar_unpaid", name: "Sales invoices unpaid 30+ days", to: "the salesperson", module: "Sales invoices" },
  { key: "svc_overdue", name: "Service cases past their deadline", to: "the person assigned", module: "After-sales service" },
];

export const ALERT_TYPE_KEYS: readonly AlertType[] = ALERT_TYPES.map((t) => t.key);
export const isAlertType = (v: unknown): v is AlertType => typeof v === "string" && (ALERT_TYPE_KEYS as readonly string[]).includes(v);
export const alertTypeDef = (k: AlertType): AlertTypeDef => ALERT_TYPES.find((t) => t.key === k) as AlertTypeDef;

/** Every number of the alerts, in one place (shown read-only on the Alerts tab). */
export const ALERTS_CONFIG = {
  runFromHourMyt: 8,
  maxPerPersonPerDay: 10,
  arUnpaidDays: 30,
  maxItemsPerType: 500,
  maxChecksPerPerson: 30,
  runBudgetMs: 120_000,
  myAlertsMax: 30,
} as const;

/** One document to alert about, with the people responsible for it. `api` is read as each person before they are told. */
export type AlertItem = {
  type: AlertType;
  id: string;
  companyId: number;
  ref: string;
  status: string;
  party: string;
  days: number;
  detail: string;
  api: string;
  page: string;
  to: number[];
};

/** Items grouped by the person responsible, minus types switched off and types the person turned off. */
export function routeAlerts(
  items: readonly AlertItem[],
  enabled: ReadonlySet<AlertType>,
  optOuts: ReadonlyMap<number, ReadonlySet<AlertType>>,
): Map<number, AlertItem[]> {
  const out = new Map<number, AlertItem[]>();
  const seen = new Set<string>();
  for (const item of items) {
    if (!enabled.has(item.type)) continue;
    for (const userId of item.to) {
      if (!Number.isFinite(userId) || userId <= 0) continue;
      if (optOuts.get(userId)?.has(item.type)) continue;
      const k = sentKey(userId, item);
      if (seen.has(k)) continue;
      seen.add(k);
      out.set(userId, [...(out.get(userId) ?? []), item]);
    }
  }
  return out;
}

export const fingerprint = (item: Pick<AlertItem, "type" | "id" | "status">): string => `${item.type}|${item.id}|${item.status}`;
export const sentKey = (userId: number, item: Pick<AlertItem, "type" | "id">): string => `${userId}|${item.type}|${item.id}`;

/** Dedupe for one person: drop items already alerted with the same status; most late first. */
export function freshForPerson(userId: number, items: readonly AlertItem[], lastSent: ReadonlyMap<string, string>): { fresh: AlertItem[]; duplicate: number } {
  const fresh = items.filter((a) => lastSent.get(sentKey(userId, a)) !== fingerprint(a));
  fresh.sort((a, b) => b.days - a.days || a.ref.localeCompare(b.ref));
  return { fresh, duplicate: items.length - fresh.length };
}

/** How many more this person may get today under the daily cap. */
export const roomToday = (sentToday: number, cap: number = ALERTS_CONFIG.maxPerPersonPerDay): number => Math.max(0, cap - sentToday);

const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? "" : "s"}`;

/** The bell notice for one alert. Never money: document, party, how late, and the link. */
export function alertText(a: AlertItem, origin: string): { title: string; body: string; category: "WARNING" } {
  const d = plural(a.days, "day");
  const title =
    a.type === "so_overdue" ? `Sales order ${a.ref} is ${d} past the delivery date`
    : a.type === "po_late" ? `PO ${a.ref} is ${d} late from the supplier`
    : a.type === "ar_unpaid" ? `Invoice ${a.ref} unpaid for ${d}`
    : `Service case ${a.ref} is ${d} past its deadline`;
  const body = [a.party, a.detail, `Open: ${origin}${a.page}`].filter(Boolean).join("\n");
  return { title: title.slice(0, 200), body: body.slice(0, 1000), category: "WARNING" };
}

/** The one extra notice when the daily cap held some back. */
export function overflowText(deferred: number): { title: string; body: string } {
  return {
    title: `${plural(deferred, "more alert")} wait for tomorrow`,
    body: `You reached today's limit of ${ALERTS_CONFIG.maxPerPersonPerDay} alerts. Ask the AI "my alerts" to see them all now.`,
  };
}

export type AlertSwitches = Record<AlertType, boolean>;

/** Stored rows → every type on or off; anything missing is off. */
export function switchesFrom(rows: readonly { alert_type: unknown; on: unknown }[]): AlertSwitches {
  const out = Object.fromEntries(ALERT_TYPE_KEYS.map((k) => [k, false])) as AlertSwitches;
  for (const r of rows) if (isAlertType(r.alert_type)) out[r.alert_type] = r.on === true || r.on === 1 || r.on === "t" || r.on === "true";
  return out;
}

export const enabledSet = (sw: AlertSwitches): Set<AlertType> => new Set(ALERT_TYPE_KEYS.filter((k) => sw[k]));

/** A PUT body {type, on} → the change, or the error to show. */
export function parseSwitchInput(body: unknown): { ok: true; type: AlertType; on: boolean } | { ok: false; error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (!isAlertType(b.type)) return { ok: false, error: `type must be one of ${ALERT_TYPE_KEYS.join(", ")}` };
  if (typeof b.on !== "boolean") return { ok: false, error: "on must be true or false" };
  return { ok: true, type: b.type, on: b.on };
}

/** Malaysia day and hour (UTC+8). */
export function mytDay(nowMs: number): { day: string; hour: number } {
  const m = new Date(nowMs + 8 * 3600_000);
  return { day: m.toISOString().slice(0, 10), hour: m.getUTCHours() };
}

/** Whole days from `from` (YYYY-MM-DD…) to `to` (YYYY-MM-DD); 0 when unreadable or not yet. */
export function daysLate(from: string, to: string): number {
  const a = Date.parse(`${String(from).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/** The read-only rules on the Alerts tab. */
export function alertRulesForDisplay(): { label: string; value: string }[] {
  return [
    { label: "Runs", value: `Once a day, from ${String(ALERTS_CONFIG.runFromHourMyt).padStart(2, "0")}:00 Malaysia time` },
    { label: "Limit", value: `${ALERTS_CONFIG.maxPerPersonPerDay} alerts per person per day; the rest wait for the next day` },
    { label: "Repeats", value: "The same document alerts again only when its status changes" },
    { label: "Who", value: "The person responsible, in the document's own company, only if they can open it with their own login through the AI Connector" },
    { label: "Delivered by", value: "The ERP notification bell and the AI's my_alerts: never email or WhatsApp, never money" },
  ];
}

/** A request body as JSON, or null when it is empty or not JSON (the caller answers 400). */
export function parseJsonOrNull(text: string): unknown {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
