import type { Env } from "../types";
import { SO_TERMINAL_STATES } from "../scm/shared/so-terminal-states";
import { FETCH_KINDS } from "./mcp-quick";
import { ALERT_TYPE_KEYS, ALERTS_CONFIG, daysLate, isAlertType, switchesFrom, type AlertItem, type AlertSwitches, type AlertType } from "./mcp-alerts";

type Db = Env["DB"];
type Row = Record<string, unknown>;

/** A read-only query with `?` placeholders. The cron run and the routes pass the database; my_alerts passes the slot's read-only sqlRead. */
export type SqlRead = (text: string, params: unknown[]) => Promise<Row[]>;

/** SqlRead over the Worker's database. */
export const dbRead = (db: Db): SqlRead => async (text, params) => (await db.prepare(text).bind(...params).all<Row>()).results;

/** `?` placeholders as `$1..$n`, for a plain Postgres read. */
export function dollarParams(text: string): string {
  let i = 0;
  return text.replace(/\?/g, () => `$${++i}`);
}

const s = (r: Row, k: string): string => (r[k] === null || r[k] === undefined ? "" : r[k] instanceof Date ? (r[k] as Date).toISOString() : String(r[k]));
const n = (r: Row, k: string): number => {
  const v = Number(r[k]);
  return Number.isFinite(v) ? v : 0;
};
const ids = (...v: unknown[]): number[] => [...new Set(v.map(Number).filter((x) => Number.isFinite(x) && x > 0))];
const ph = (k: number): string => Array.from({ length: k }, () => "?").join(", ");
const LIMIT = ALERTS_CONFIG.maxItemsPerType;

/** The admin's switch per type (missing = off). */
export async function alertSwitches(q: SqlRead): Promise<AlertSwitches> {
  const r = await q("SELECT alert_type, enabled FROM mcp_alert_types", []);
  return switchesFrom(r.map((x) => ({ alert_type: x.alert_type, on: x.enabled })));
}

/** Sets one type on or off; returns every switch after. */
export async function setAlertSwitch(db: Db, type: AlertType, on: boolean, by: number): Promise<AlertSwitches> {
  await db
    .prepare("INSERT INTO mcp_alert_types (alert_type, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (alert_type) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by")
    .bind(type, on, new Date().toISOString(), by)
    .run();
  return alertSwitches(dbRead(db));
}

/** The types this person turned off for themselves. */
export async function optOutsFor(q: SqlRead, userId: number): Promise<Set<AlertType>> {
  const r = await q("SELECT alert_type FROM mcp_alert_prefs WHERE user_id = ? AND off = true", [userId]);
  return new Set(r.map((x) => s(x, "alert_type")).filter(isAlertType));
}

/** Everyone's turned-off types. */
export async function allOptOuts(q: SqlRead): Promise<Map<number, Set<AlertType>>> {
  const r = await q("SELECT user_id, alert_type FROM mcp_alert_prefs WHERE off = true", []);
  const out = new Map<number, Set<AlertType>>();
  for (const x of r) {
    const t = s(x, "alert_type");
    if (!isAlertType(t)) continue;
    const u = n(x, "user_id");
    out.set(u, (out.get(u) ?? new Set<AlertType>()).add(t));
  }
  return out;
}

/** on = the person wants this type. An upsert of their own row; nothing is deleted. */
export async function setMyAlert(db: Db, userId: number, type: AlertType, on: boolean): Promise<void> {
  await db
    .prepare("INSERT INTO mcp_alert_prefs (user_id, alert_type, off, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, alert_type) DO UPDATE SET off = EXCLUDED.off, updated_at = EXCLUDED.updated_at")
    .bind(userId, type, !on, new Date().toISOString())
    .run();
}

/** Which rows a loader reads: one person (my_alerts) or everyone (the run), one company or all. */
export type Narrow = { forUser: number | null; companyId: number | null };

const soApi = FETCH_KINDS.sales_order;
const poApi = FETCH_KINDS.purchase_order;
const siApi = FETCH_KINDS.sales_invoice;
const caseApi = FETCH_KINDS.assr_case;

/** Open sales orders past their customer delivery date → the salesperson's login. */
export async function loadSoOverdue(q: SqlRead, today: string, w: Narrow): Promise<AlertItem[]> {
  const r = await q(
    `SELECT o.doc_no, o.company_id, o.status, o.debtor_name, o.customer_delivery_date AS due, st.user_id
       FROM scm.mfg_sales_orders o JOIN scm.staff st ON st.id = o.salesperson_id
      WHERE o.customer_delivery_date IS NOT NULL AND o.customer_delivery_date < ?
        AND o.status::text NOT IN (${ph(SO_TERMINAL_STATES.length)}) AND COALESCE(o.on_hold, false) = false
        AND st.user_id IS NOT NULL${w.forUser ? " AND st.user_id = ?" : ""}${w.companyId ? " AND o.company_id = ?" : ""}
      ORDER BY o.customer_delivery_date ASC LIMIT ${LIMIT}`,
    [today, ...SO_TERMINAL_STATES, ...(w.forUser ? [w.forUser] : []), ...(w.companyId ? [w.companyId] : [])],
  );
  return r.map((x) => {
    const id = s(x, "doc_no");
    const due = s(x, "due").slice(0, 10);
    return { type: "so_overdue" as const, id, companyId: n(x, "company_id"), ref: id, status: `${s(x, "status")}@${due}`, party: s(x, "debtor_name"), days: daysLate(due, today), detail: `Delivery date ${due}`, api: soApi.api(id), page: soApi.page(id), to: ids(x.user_id) };
  });
}

const PO_DUE = "GREATEST(p.expected_at, p.supplier_delivery_date_2, p.supplier_delivery_date_3, p.supplier_delivery_date_4)";

/** Outstanding purchase orders past the latest supplier date → the login of the person who raised the PO. */
export async function loadPoLate(q: SqlRead, today: string, w: Narrow): Promise<AlertItem[]> {
  const r = await q(
    `SELECT p.id, p.po_number, p.company_id, p.status, sp.name AS supplier, ${PO_DUE} AS due, st.user_id
       FROM scm.purchase_orders p JOIN scm.staff st ON st.id = p.created_by LEFT JOIN scm.suppliers sp ON sp.id = p.supplier_id
      WHERE p.status::text IN ('SUBMITTED', 'PARTIALLY_RECEIVED') AND COALESCE(p.on_hold, false) = false
        AND ${PO_DUE} IS NOT NULL AND ${PO_DUE} < ?
        AND st.user_id IS NOT NULL${w.forUser ? " AND st.user_id = ?" : ""}${w.companyId ? " AND p.company_id = ?" : ""}
      ORDER BY ${PO_DUE} ASC LIMIT ${LIMIT}`,
    [today, ...(w.forUser ? [w.forUser] : []), ...(w.companyId ? [w.companyId] : [])],
  );
  return r.map((x) => {
    const id = s(x, "id");
    const d = s(x, "due").slice(0, 10);
    return { type: "po_late" as const, id, companyId: n(x, "company_id"), ref: s(x, "po_number") || id, status: `${s(x, "status")}@${d}`, party: s(x, "supplier"), days: daysLate(d, today), detail: `Supplier date ${d}`, api: poApi.api(id), page: poApi.page(id), to: ids(x.user_id) };
  });
}

/** The day ALERTS_CONFIG.arUnpaidDays before today. */
export const arCutoff = (today: string): string => new Date(Date.parse(`${today}T00:00:00Z`) - ALERTS_CONFIG.arUnpaidDays * 86_400_000).toISOString().slice(0, 10);

/** Sales invoices still owing arUnpaidDays+ days after the invoice date → the salesperson's login. */
export async function loadArUnpaid(q: SqlRead, today: string, w: Narrow): Promise<AlertItem[]> {
  const r = await q(
    `SELECT i.id, i.invoice_number, i.company_id, i.status, i.debtor_name, i.invoice_date, st.user_id
       FROM scm.sales_invoices i JOIN scm.staff st ON st.id = i.salesperson_id
      WHERE i.status::text IN ('SENT', 'PARTIALLY_PAID') AND COALESCE(i.total_sen, 0) - COALESCE(i.paid_sen, 0) > 0
        AND i.invoice_date IS NOT NULL AND i.invoice_date <= ?
        AND st.user_id IS NOT NULL${w.forUser ? " AND st.user_id = ?" : ""}${w.companyId ? " AND i.company_id = ?" : ""}
      ORDER BY i.invoice_date ASC LIMIT ${LIMIT}`,
    [arCutoff(today), ...(w.forUser ? [w.forUser] : []), ...(w.companyId ? [w.companyId] : [])],
  );
  return r.map((x) => {
    const id = s(x, "id");
    const d = s(x, "invoice_date").slice(0, 10);
    return { type: "ar_unpaid" as const, id, companyId: n(x, "company_id"), ref: s(x, "invoice_number") || id, status: s(x, "status"), party: s(x, "debtor_name"), days: daysLate(d, today), detail: `Invoiced ${d}`, api: siApi.api(id), page: siApi.page(id), to: ids(x.user_id) };
  });
}

/** Open service cases past their deadline → the people assigned. */
export async function loadServiceOverdue(q: SqlRead, nowMs: number, today: string, w: Narrow): Promise<AlertItem[]> {
  const r = await q(
    `SELECT id, assr_no, company_id, stage, customer_name, deadline_at, assigned_to, assigned_to_2
       FROM public.assr_cases
      WHERE COALESCE(status, '') <> 'Closed' AND archived_at IS NULL
        AND deadline_at IS NOT NULL AND deadline_at <> '' AND deadline_at < ?
        AND (assigned_to IS NOT NULL OR assigned_to_2 IS NOT NULL)${w.forUser ? " AND (assigned_to = ? OR assigned_to_2 = ?)" : ""}${w.companyId ? " AND company_id = ?" : ""}
      ORDER BY deadline_at ASC LIMIT ${LIMIT}`,
    [new Date(nowMs).toISOString(), ...(w.forUser ? [w.forUser, w.forUser] : []), ...(w.companyId ? [w.companyId] : [])],
  );
  return r.map((x) => {
    const id = s(x, "id");
    const d = s(x, "deadline_at").slice(0, 10);
    return { type: "svc_overdue" as const, id, companyId: n(x, "company_id"), ref: s(x, "assr_no") || `#${id}`, status: `${s(x, "stage")}@${s(x, "deadline_at").slice(0, 16)}`, party: s(x, "customer_name"), days: daysLate(d, today), detail: `Deadline ${d}`, api: caseApi.api(id), page: caseApi.page(id), to: ids(x.assigned_to, x.assigned_to_2) };
  });
}

/** Every item of the switched-on types; a loader that fails is reported, not fatal. */
export async function loadAlertItems(q: SqlRead, types: ReadonlySet<AlertType>, today: string, nowMs: number, w: Narrow): Promise<{ items: AlertItem[]; problems: string[] }> {
  const items: AlertItem[] = [];
  const problems: string[] = [];
  const load: Record<AlertType, () => Promise<AlertItem[]>> = {
    so_overdue: () => loadSoOverdue(q, today, w),
    po_late: () => loadPoLate(q, today, w),
    ar_unpaid: () => loadArUnpaid(q, today, w),
    svc_overdue: () => loadServiceOverdue(q, nowMs, today, w),
  };
  for (const t of ALERT_TYPE_KEYS) {
    if (!types.has(t)) continue;
    try {
      items.push(...(await load[t]()));
    } catch (e) {
      problems.push(`${t}: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`);
    }
  }
  return { items, problems };
}

async function chunked(userIds: number[], run: (chunk: number[]) => Promise<Row[]>): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < userIds.length; i += 300) out.push(...(await run(userIds.slice(i, i + 300))));
  return out;
}

/** The companies each person may work in: their user_companies grants (no grant at all = every company, as companyContext). */
export async function companyGrants(q: SqlRead, userIds: number[]): Promise<Map<number, Set<number>>> {
  const out = new Map<number, Set<number>>();
  const rows = await chunked(userIds, (c) => q(`SELECT user_id, company_id FROM user_companies WHERE user_id IN (${ph(c.length)})`, c));
  for (const g of rows) {
    const u = n(g, "user_id");
    out.set(u, (out.get(u) ?? new Set<number>()).add(n(g, "company_id")));
  }
  return out;
}

/** Is this company one the person works in? */
export const inCompany = (grants: ReadonlyMap<number, ReadonlySet<number>>, userId: number, companyId: number): boolean => {
  const g = grants.get(userId);
  return !g || g.size === 0 || g.has(companyId);
};

/** sentKey → the fingerprint last alerted, and how many alerts each person got today. */
export async function sentLedger(q: SqlRead, userIds: number[], day: string): Promise<{ last: Map<string, string>; today: Map<number, number> }> {
  const last = new Map<string, string>();
  const today = new Map<number, number>();
  const rows = await chunked(userIds, (c) => q(`SELECT user_id, alert_type, item_id, fingerprint, day FROM mcp_alert_ledger WHERE user_id IN (${ph(c.length)})`, c));
  for (const x of rows) {
    const u = n(x, "user_id");
    last.set(`${u}|${s(x, "alert_type")}|${s(x, "item_id")}`, s(x, "fingerprint"));
    if (s(x, "day") === day) today.set(u, (today.get(u) ?? 0) + 1);
  }
  return { last, today };
}

/** Records one alert as sent (the dedupe row). */
export async function recordSent(db: Db, userId: number, item: AlertItem, day: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO mcp_alert_ledger (user_id, alert_type, item_id, fingerprint, day, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, alert_type, item_id) DO UPDATE SET fingerprint = EXCLUDED.fingerprint, day = EXCLUDED.day, created_at = EXCLUDED.created_at`,
    )
    .bind(userId, item.type, item.id, `${item.type}|${item.id}|${item.status}`, day, new Date().toISOString())
    .run();
}

/** The people already done (or being done) today. */
export async function doneToday(q: SqlRead, day: string): Promise<Set<number>> {
  const r = await q("SELECT user_id FROM mcp_alert_runs WHERE day = ?", [day]);
  return new Set(r.map((x) => n(x, "user_id")));
}

/** Claims today's run for one person; false = another run has it. */
export async function claimPerson(db: Db, day: string, userId: number): Promise<boolean> {
  const r = await db.prepare("INSERT INTO mcp_alert_runs (day, user_id, started_at) VALUES (?, ?, ?) ON CONFLICT (day, user_id) DO NOTHING RETURNING user_id").bind(day, userId, new Date().toISOString()).first<Row>();
  return !!r;
}

/** The counts of one person's run. Never a notice text. */
export async function finishPerson(db: Db, day: string, userId: number, c: { sent: number; deferred: number; hidden: number; note: string }): Promise<void> {
  await db
    .prepare("UPDATE mcp_alert_runs SET finished_at = ?, sent = ?, deferred = ?, hidden = ?, note = ? WHERE day = ? AND user_id = ?")
    .bind(new Date().toISOString(), c.sent, c.deferred, c.hidden, c.note.slice(0, 300), day, userId)
    .run();
}

/** The last days' runs, summed per day (the admin's Alerts tab). */
export async function lastRuns(q: SqlRead, days: number): Promise<{ day: string; people: number; sent: number; deferred: number; hidden: number }[]> {
  const r = await q(
    `SELECT day, COUNT(*) AS people, COALESCE(SUM(sent), 0) AS sent, COALESCE(SUM(deferred), 0) AS deferred, COALESCE(SUM(hidden), 0) AS hidden FROM mcp_alert_runs GROUP BY day ORDER BY day DESC LIMIT ${Math.max(1, Math.min(30, days))}`,
    [],
  );
  return r.map((x) => ({ day: s(x, "day"), people: n(x, "people"), sent: n(x, "sent"), deferred: n(x, "deferred"), hidden: n(x, "hidden") }));
}

/** Every company (id and code), for my_alerts without a company: the person's own grants then pick theirs. */
export async function allCompanies(q: SqlRead): Promise<{ id: number; code: string }[]> {
  const rows = await q("SELECT id, code FROM companies ORDER BY id", []);
  return rows.map((r) => ({ id: n(r, "id"), code: String(r.code ?? n(r, "id")) })).filter((r) => r.id > 0);
}

/** The company id for a code (HOUZS / 2990), or null. */
export async function companyIdOf(q: SqlRead, code: string): Promise<number | null> {
  const r = await q("SELECT id FROM companies WHERE lower(code) = lower(?) LIMIT 1", [code]);
  return r[0] ? n(r[0], "id") || null : null;
}
