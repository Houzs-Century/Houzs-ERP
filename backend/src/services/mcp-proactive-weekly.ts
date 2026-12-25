import type { Env } from "../types";
import { NO_GUIDE_NOTE } from "./mcp-howto";

type Db = Env["DB"];
type Row = Record<string, unknown>;

const DAY = 86_400_000;
const s = (r: Row | null | undefined, k: string): string => {
  const v = r ? r[k] : null;
  return v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v);
};
const n = (r: Row | null | undefined, k: string): number => Number(s(r, k)) || 0;

/**
 * The weekly AI report (as Hookka PR F). Counts only: it never reads or stores the text of a question or an answer
 * (mcp_calls.target is never selected). Built for the last full Monday-to-Sunday week, Malaysia time, on Monday from
 * runFromHourMyt by the 30-minute alert cron; one row per week (id = that Monday), a second run keeps the first,
 * rows are never deleted. Two texts are stored: the admin's (top tools, most active people, unanswered by tool) and
 * staff's (the numbers only). Nothing is sent anywhere: no email, no WhatsApp; it is read on System > AI Connector.
 */
export const WEEKLY_CONFIG = { runFromHourMyt: 9, topN: 5 } as const;

/** Clients that are not a person asking: the leak check and the brief / alerts runs. */
export const NOT_A_QUESTION_CLIENTS = ["mcpc_leak_check", "mcpc_brief"] as const;

export type Week = { id: string; from: string; to: string; fromDay: string; toDay: string };

/** The last full Monday-to-Sunday week before `now`, Malaysia time: [from, to) as ISO instants, id = that Monday. */
export function lastWeek(now: number): Week {
  const my = new Date(now + 8 * 3600_000);
  const dow = (my.getUTCDay() + 6) % 7;
  const mondayMs = Date.parse(`${my.toISOString().slice(0, 10)}T00:00:00Z`) - dow * DAY;
  return weekFrom(new Date(mondayMs - 7 * DAY).toISOString().slice(0, 10));
}

function weekFrom(monday: string): Week {
  const ms = Date.parse(`${monday}T00:00:00Z`);
  const next = new Date(ms + 7 * DAY).toISOString().slice(0, 10);
  return { id: monday, from: new Date(`${monday}T00:00:00+08:00`).toISOString(), to: new Date(`${next}T00:00:00+08:00`).toISOString(), fromDay: monday, toDay: new Date(ms + 6 * DAY).toISOString().slice(0, 10) };
}

/** The week starting on `monday` (YYYY-MM-DD), or null unless it is a real Monday of a week already over at `now`. */
export function weekOf(monday: unknown, now: number): Week | null {
  if (typeof monday !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(monday)) return null;
  const ms = Date.parse(`${monday}T00:00:00Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== monday || new Date(ms).getUTCDay() !== 1) return null;
  if (monday > lastWeek(now).id) return null;
  return weekFrom(monday);
}

/** Is the weekly run due now (Monday, at or after the run hour, Malaysia time)? */
export function weeklyDue(now: number): boolean {
  const my = new Date(now + 8 * 3600_000);
  return my.getUTCDay() === 1 && my.getUTCHours() >= WEEKLY_CONFIG.runFromHourMyt;
}

export type WeeklyStats = {
  questions: number;
  people: number;
  failed: number;
  unanswered: number;
  proposed: number;
  changesDone: number;
  alertsSent: number;
  alertPeople: number;
  topTools: { tool: string; n: number }[];
  unansweredByTool: { tool: string; n: number }[];
  topPeople: { name: string; n: number }[];
};

const notClient = `COALESCE(client_id, '') NOT IN (${NOT_A_QUESTION_CLIENTS.map(() => "?").join(", ")}) AND COALESCE(status, 0) <> 429`;

/** The week's counts. Reads tool names, counts and the people's names; never a question or an answer. */
export async function gatherStats(db: Db, w: Week): Promise<WeeklyStats> {
  const range = [w.from, w.to];
  const q = async (sql: string, args: unknown[]): Promise<Row[]> => (await db.prepare(sql).bind(...args).all<Row>()).results;
  const [totals] = await q(
    `SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS people, COUNT(*) FILTER (WHERE ok = 0) AS failed, COUNT(*) FILTER (WHERE note = ?) AS unanswered
       FROM mcp_calls WHERE created_at >= ? AND created_at < ? AND ${notClient}`,
    [NO_GUIDE_NOTE, ...range, ...NOT_A_QUESTION_CLIENTS],
  );
  const tools = await q(`SELECT tool, COUNT(*) AS n FROM mcp_calls WHERE created_at >= ? AND created_at < ? AND ${notClient} GROUP BY tool ORDER BY n DESC, tool LIMIT ${WEEKLY_CONFIG.topN}`, [...range, ...NOT_A_QUESTION_CLIENTS]);
  const gaps = await q(`SELECT tool, COUNT(*) AS n FROM mcp_calls WHERE created_at >= ? AND created_at < ? AND note = ? AND ${notClient} GROUP BY tool ORDER BY n DESC, tool LIMIT ${WEEKLY_CONFIG.topN}`, [...range, NO_GUIDE_NOTE, ...NOT_A_QUESTION_CLIENTS]);
  const people = await q(
    `SELECT u.name, COUNT(*) AS n FROM mcp_calls c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.created_at >= ? AND c.created_at < ? AND COALESCE(c.client_id, '') NOT IN (${NOT_A_QUESTION_CLIENTS.map(() => "?").join(", ")}) AND COALESCE(c.status, 0) <> 429
      GROUP BY u.name ORDER BY n DESC, u.name LIMIT ${WEEKLY_CONFIG.topN}`,
    [...range, ...NOT_A_QUESTION_CLIENTS],
  );
  const [changes] = await q(`SELECT COUNT(*) AS proposed, COUNT(*) FILTER (WHERE outcome = 'done') AS done FROM mcp_pending_actions WHERE created_at >= ? AND created_at < ?`, range);
  const [alerts] = await q(`SELECT COALESCE(SUM(sent), 0) AS sent, COUNT(*) FILTER (WHERE COALESCE(sent, 0) > 0) AS people FROM mcp_alert_runs WHERE day >= ? AND day <= ?`, [w.fromDay, w.toDay]);
  return {
    questions: n(totals, "n"),
    people: n(totals, "people"),
    failed: n(totals, "failed"),
    unanswered: n(totals, "unanswered"),
    proposed: n(changes, "proposed"),
    changesDone: n(changes, "done"),
    alertsSent: n(alerts, "sent"),
    alertPeople: n(alerts, "people"),
    topTools: tools.map((r) => ({ tool: s(r, "tool"), n: n(r, "n") })),
    unansweredByTool: gaps.map((r) => ({ tool: s(r, "tool"), n: n(r, "n") })),
    topPeople: people.map((r) => ({ name: s(r, "name") || "(unknown)", n: n(r, "n") })),
  };
}

const times = (k: number): string => `${k} time${k === 1 ? "" : "s"}`;

/** The admin's text (everything) and staff's (the numbers only: no names, no tools of anyone). Pure. */
export function composeReport(w: Pick<Week, "fromDay" | "toDay">, st: WeeklyStats): { admin: string; staff: string } {
  const shared = [
    `AI Connector weekly report, ${w.fromDay} to ${w.toDay}`,
    "",
    `1. Questions asked: ${st.questions} (${st.people} ${st.people === 1 ? "person" : "people"})`,
    `2. Calls that failed: ${st.failed}`,
    `3. Questions with no guide found: ${st.unanswered}`,
    `4. ERP changes proposed through the AI: ${st.proposed} (done: ${st.changesDone})`,
    `5. Alerts sent to the person responsible: ${st.alertsSent} (to ${st.alertPeople} ${st.alertPeople === 1 ? "person" : "people"})`,
  ];
  const admin = [...shared];
  if (st.topTools.length) admin.push("", `Most used tools: ${st.topTools.map((t) => `${t.tool} ${times(t.n)}`).join(", ")}`);
  if (st.topPeople.length) admin.push("", `Most active people: ${st.topPeople.map((p) => `${p.name} ${times(p.n)}`).join(", ")}`);
  if (st.unansweredByTool.length) {
    admin.push("", "No guide found, by tool (the questions themselves are not kept here):");
    for (const g of st.unansweredByTool) admin.push(`- ${g.tool}: ${g.n}`);
  }
  return { admin: admin.join("\n"), staff: [...shared, "", "Details are shown to the AI Connector admin only."].join("\n") };
}

export type StoredReport = { id: string; createdAt: string; textAdmin: string; textStaff: string };

/** Builds and stores one week's report (last week by default). A second run for the same week keeps the first. */
export async function runWeeklyReport(db: Db, now: number, monday: string | null): Promise<{ ok: true; id: string; created: boolean; questions: number } | { ok: false; error: string }> {
  const w = monday === null ? lastWeek(now) : weekOf(monday, now);
  if (!w) return { ok: false, error: "week must be a YYYY-MM-DD Monday of a finished week (Malaysia time)." };
  const have = await db.prepare("SELECT id FROM mcp_weekly_reports WHERE id = ?").bind(w.id).first<Row>();
  if (have) return { ok: true, id: w.id, created: false, questions: 0 };
  const stats = await gatherStats(db, w);
  const text = composeReport(w, stats);
  const r = await db
    .prepare("INSERT INTO mcp_weekly_reports (id, period_from, period_to, created_at, stats_json, text_admin, text_staff) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING id")
    .bind(w.id, w.from, w.to, new Date(now).toISOString(), JSON.stringify({ ...stats, topPeople: stats.topPeople.length }), text.admin, text.staff)
    .first<Row>();
  return { ok: true, id: w.id, created: !!r, questions: stats.questions };
}

/** The cron's call: build last week's report on Monday from the run hour, once. */
export async function weeklyReportIfDue(db: Db, now: number): Promise<{ ok: true; id: string; created: boolean; questions: number } | { ok: false; error: string } | null> {
  return weeklyDue(now) ? runWeeklyReport(db, now, null) : null;
}

/** The newest stored reports, newest first. */
export async function latestReports(db: Db, k: number): Promise<StoredReport[]> {
  const r = await db.prepare(`SELECT id, created_at, text_admin, text_staff FROM mcp_weekly_reports ORDER BY id DESC LIMIT ${Math.max(1, Math.min(12, k))}`).all<Row>();
  return r.results.map((x) => ({ id: s(x, "id"), createdAt: s(x, "created_at"), textAdmin: s(x, "text_admin"), textStaff: s(x, "text_staff") }));
}

/** What a viewer may read: the admin the full text, everyone else the numbers. */
export function reportFor(r: StoredReport, admin: boolean): { weekStart: string; createdAt: string; full: boolean; text: string } {
  return { weekStart: r.id, createdAt: r.createdAt, full: admin, text: admin ? r.textAdmin : r.textStaff };
}
