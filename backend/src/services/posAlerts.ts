import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Env } from "../types";
import { getDb } from "../db/client";
import { pos_alerts, pos_event_links, pos_settings, pos_terminals } from "../db/schema";
import { normalizePosSettingsGroup } from "../scm/shared/pos-settings";
import { fmtDate, fmtSen } from "../scm/shared/format";
import { postPersonalNotice } from "./personalNotice";
import { usersOnDeskFor } from "./permissionHolders";
import { alertTitle, mytDate, reconcileAlerts, summaryDue, tellDue, wantedAlerts, type AlertType, type OpenAlert, type TerminalFacts } from "../routes/lib/pos-alerts";
import { aggregateSales } from "../routes/lib/pos-report";
import { loadReportSales } from "../routes/lib/pos-report-load";

type Db = ReturnType<typeof getDb>;

/** pos_terminals joined with the event's name and dates, as the rules want. */
export async function loadTerminalFacts(db: Db, companyId: number): Promise<TerminalFacts[]> {
  const rows = await db.execute<{
    id: number | string; code: string; device_name: string | null; active: boolean; project_id: number | string | null; event_name: string | null; event_start: string | null; event_end: string | null;
    prepared_at: string | Date | null; last_seen_at: string | Date | null; last_sync_at: string | Date | null; pending_count: number | string; pending_amount_sen: number | string;
    last_known_pending_count: number | string; last_known_pending_sen: number | string; db_empty_at: string | Date | null;
  }>(sql`
    SELECT t.id, t.code, t.device_name, t.active, t.project_id, p.name AS event_name, p.start_date::text AS event_start, p.end_date::text AS event_end,
           t.prepared_at, t.last_seen_at, t.last_sync_at, t.pending_count, t.pending_amount_sen, t.last_known_pending_count, t.last_known_pending_sen, t.db_empty_at
      FROM pos_terminals t
      LEFT JOIN projects p ON p.id = t.project_id AND p.company_id = t.company_id
     WHERE t.company_id = ${companyId}
     ORDER BY t.code`);
  const iso = (v: string | Date | null): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString());
  return rows.map((r) => ({
    id: Number(r.id), code: r.code, device_name: r.device_name, active: !!r.active, project_id: r.project_id == null ? null : Number(r.project_id), event_name: r.event_name, event_start: r.event_start, event_end: r.event_end,
    prepared_at: iso(r.prepared_at), last_seen_at: iso(r.last_seen_at), last_sync_at: iso(r.last_sync_at), pending_count: Number(r.pending_count), pending_amount_sen: Number(r.pending_amount_sen),
    last_known_pending_count: Number(r.last_known_pending_count), last_known_pending_sen: Number(r.last_known_pending_sen), db_empty_at: iso(r.db_empty_at),
  }));
}

export async function generalSettings(db: Db, companyId: number) {
  const rows = await db.select({ value: pos_settings.value }).from(pos_settings).where(and(eq(pos_settings.company_id, companyId), eq(pos_settings.group, "general"))).limit(1);
  return normalizePosSettingsGroup("general", rows.length ? rows[0].value : null);
}

const WHERE_SYNC = "Open POS Admin in the menu, then Sync Status.";

function alertBody(type: AlertType, t: TerminalFacts, detail: Record<string, unknown>): string {
  const till = `till ${t.code}${t.device_name ? ` (${t.device_name})` : ""}`;
  if (type === "DATA_LOST") {
    return `T${till.slice(1)} came back with an empty memory. ${Number(detail.last_known_pending_count ?? 0)} bill(s), ${fmtSen(Number(detail.last_known_pending_sen ?? 0))}, never reached the ERP. Load its backup file houzs_pos_${t.code}_backup.json with Import backup, then acknowledge this warning. ${WHERE_SYNC}`;
  }
  if (type === "PENDING_STALE") {
    return `${t.pending_count} bill(s), ${fmtSen(t.pending_amount_sen)}, have waited on ${till} for ${Number(detail.days_since_sync ?? 0)} day(s). Connect the device to the internet and open the POS app so it sends them. If the device is lost, import its backup file. ${WHERE_SYNC}`;
  }
  return `The event ended on ${fmtDate(String(detail.event_end ?? ""))} and ${till} still has ${t.pending_count} bill(s), ${fmtSen(t.pending_amount_sen)}, not sent${detail.never_synced ? ". It never synced during the event" : ""}. Sync the device or import its backup file so the event's sales and stock are complete. ${WHERE_SYNC}`;
}

/** The POS desk of the company, plus the person in charge of the event. */
async function eventPeople(db: Db, companyId: number, deskIds: number[], projectId: number | null): Promise<number[]> {
  if (projectId == null) return deskIds;
  const rows = await db.execute<{ id: number | string }>(sql`
    SELECT u.id FROM projects p JOIN users u ON u.id = p.pic_id AND u.status = 'active'
     WHERE p.id = ${projectId} AND p.company_id = ${companyId}`);
  return [...new Set([...deskIds, ...rows.map((r) => Number(r.id))])];
}

export type PosAlertRun = { companies: number; opened: number; resolved: number; told: number; summaries: number; errors: number };

export async function runPosAlerts(env: Env, nowMs = Date.now()): Promise<PosAlertRun> {
  const db = getDb(env);
  const out: PosAlertRun = { companies: 0, opened: 0, resolved: 0, told: 0, summaries: 0, errors: 0 };
  const companies = await db.execute<{ company_id: number | string }>(sql`SELECT DISTINCT company_id FROM pos_terminals`);
  const nowIso = new Date(nowMs).toISOString();
  for (const row of companies) {
    const companyId = Number(row.company_id);
    out.companies += 1;
    try {
      const general = await generalSettings(db, companyId);
      const terminals = await loadTerminalFacts(db, companyId);
      const byId = new Map(terminals.map((t) => [t.id, t]));
      const thresholds = { pendingDays: general.alert_pending_days, eventEndDays: general.alert_event_end_days };
      const wanted = terminals.flatMap((t) => wantedAlerts(t, thresholds, nowMs));
      const openRows = await db.select().from(pos_alerts).where(and(eq(pos_alerts.company_id, companyId), isNull(pos_alerts.resolved_at)));
      const open: OpenAlert[] = openRows.map((a) => ({ id: a.id, type: a.type as AlertType, terminal_id: a.terminal_id, project_id: a.project_id, email_sent_at: a.email_sent_at, last_resent_at: a.last_resent_at }));
      const { toOpen, toResolve } = reconcileAlerts(open, wanted);
      if (toResolve.length) {
        await db.update(pos_alerts).set({ resolved_at: nowIso }).where(inArray(pos_alerts.id, toResolve.map((a) => a.id)));
        out.resolved += toResolve.length;
      }
      for (const w of toOpen) {
        const [ins] = await db.insert(pos_alerts).values({ company_id: companyId, type: w.type, terminal_id: w.terminal_id, project_id: w.project_id, detail: w.detail }).returning({ id: pos_alerts.id });
        out.opened += 1;
        open.push({ id: ins.id, type: w.type, terminal_id: w.terminal_id, project_id: w.project_id, email_sent_at: null, last_resent_at: null });
      }
      const desk = (await usersOnDeskFor(env, "pos.manage", { companyId })).userIds;
      const stillOpen = open.filter((a) => !toResolve.some((r) => r.id === a.id));
      for (const a of stillOpen) {
        if (!tellDue(a, nowMs)) continue;
        const t = a.terminal_id == null ? undefined : byId.get(a.terminal_id);
        if (!t) continue;
        const userIds = await eventPeople(db, companyId, desk, a.project_id);
        if (!userIds.length) continue;
        const detail = wanted.find((w) => w.type === a.type && w.terminal_id === a.terminal_id)?.detail ?? {};
        await postPersonalNotice(env, {
          userIds,
          category: "WARNING",
          title: alertTitle(a.type, t.code, t.event_name, fmtDate(mytDate(nowMs))),
          body: alertBody(a.type, t, detail),
          source: `pos_alert:${a.id}`,
          expiresDays: 2,
        });
        await db.update(pos_alerts).set(a.email_sent_at ? { last_resent_at: nowIso } : { email_sent_at: nowIso }).where(eq(pos_alerts.id, a.id));
        out.told += 1;
      }
      out.summaries += await tellDueSummaries(env, db, companyId, desk, terminals, nowMs);
    } catch (e) {
      out.errors += 1;
      console.error(`[pos-alerts] company ${companyId}`, e);
    }
  }
  return out;
}

/** One notice per finished event. email_sent_at, last_resent_at and summary_sent_at record when people were told. */
async function tellDueSummaries(env: Env, db: Db, companyId: number, desk: number[], terminals: TerminalFacts[], nowMs: number): Promise<number> {
  const events = await db.execute<{ id: number | string; project_id: number | string; name: string; end_date: string | null; summary_sent_at: string | Date | null }>(sql`
    SELECT l.id, l.project_id, p.name, p.end_date::text AS end_date, l.summary_sent_at
      FROM pos_event_links l JOIN projects p ON p.id = l.project_id AND p.company_id = l.company_id
     WHERE l.company_id = ${companyId} AND l.summary_sent_at IS NULL AND p.end_date IS NOT NULL`);
  let told = 0;
  for (const ev of events) {
    const pid = Number(ev.project_id);
    const mine = terminals.filter((t) => t.project_id === pid);
    if (!summaryDue({ end_date: ev.end_date, summary_sent_at: null }, mine, nowMs)) continue;
    const userIds = await eventPeople(db, companyId, desk, pid);
    if (!userIds.length) continue;
    const totals = aggregateSales(await loadReportSales(db, companyId, { projectId: pid }));
    await postPersonalNotice(env, {
      userIds,
      category: "GENERAL",
      title: `Till sales summary: ${ev.name}, ended ${fmtDate(ev.end_date)}`,
      body: `${totals.bills} bill(s), net sales ${fmtSen(totals.net_sen)}. The full report, with Download CSV, is in the menu under POS Admin, then Sales Report.`,
      source: `pos_summary:${pid}`,
    });
    await db.update(pos_event_links).set({ summary_sent_at: new Date(nowMs).toISOString() }).where(eq(pos_event_links.id, Number(ev.id)));
    told += 1;
  }
  return told;
}
