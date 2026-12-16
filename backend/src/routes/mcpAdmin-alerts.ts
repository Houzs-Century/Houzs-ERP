import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import type { Env } from "../types";
import { audit } from "../services/audit";
import { timingSafeEqualStr } from "../services/auth";
import { AI_CONNECTOR_VIA, MCP_SESSION_ORIGIN } from "../services/audit-session";
import { hasMcpAccess } from "../services/mcp-store";
import { ALERT_TYPES, ALERTS_CONFIG, alertRulesForDisplay, parseJsonOrNull, parseSwitchInput } from "../services/mcp-alerts";
import { alertSwitches, dbRead, lastRuns, optOutsFor, setAlertSwitch, setMyAlert } from "../services/mcp-alerts-store";
import { runOwnerAlerts } from "../services/mcp-alerts-run";
import { latestReports, reportFor, runWeeklyReport } from "../services/mcp-proactive-weekly";
import { isMcpAdmin } from "./mcp";

type HonoEnv = { Bindings: Env };

/** The header and secret the manual alert run needs (the daily run itself is the in-process 30-minute cron). */
export const ALERTS_RUN_HEADER = "x-alerts-run-secret";
const runSecret = (env: Env): string => String((env as Env & { MCP_ALERTS_RUN_SECRET?: string }).MCP_ALERTS_RUN_SECRET ?? "");

/** True when the request came in on an AI Connector token (never allowed to run or change alerts). */
export function viaAiToken(c: Context<HonoEnv>): boolean {
  const u = c.get("user") as { audit_via?: string | null } | undefined;
  return c.get("sessionOrigin") === MCP_SESSION_ORIGIN || u?.audit_via === AI_CONNECTOR_VIA;
}

/** Super Admin (owner rule 2026-12-17): the `*` permission on the person's own login (no AI token, no view-as), not `ai_connector.manage`. */
export function isSuperAdmin(c: Context<HonoEnv>): boolean {
  const u = c.get("user") as { permissions_set?: Set<string>; impersonator?: unknown } | undefined;
  return !!u?.permissions_set?.has("*") && !c.get("sessionOrigin") && !u.impersonator && !viaAiToken(c);
}

/** isSuperAdmin as middleware. */
export const superAdminOnly: MiddlewareHandler<HonoEnv> = async (c, next) => {
  if (!isSuperAdmin(c)) return c.json({ error: "Only the Super Admin can do that, signed in with their own login." }, 403);
  await next();
};

/** System › AI Connector endpoints of the alerts work area, mounted at /api/mcp-admin by routes/mcpAdmin.ts. */
export const alertsRoutes = new Hono<HonoEnv>();

alertsRoutes.get("/alerts", async (c) => {
  const u = c.get("user");
  const admin = isSuperAdmin(c);
  const [sw, mine, allowed] = await Promise.all([alertSwitches(dbRead(c.env.DB)), optOutsFor(dbRead(c.env.DB), u.id), hasMcpAccess(c.env.DB, u.id, isMcpAdmin(u))]);
  return c.json({
    isAdmin: admin,
    allowed,
    types: ALERT_TYPES.map((t) => ({ key: t.key, name: t.name, to: t.to, module: t.module, on: sw[t.key], mine: !mine.has(t.key) })),
    rules: alertRulesForDisplay(),
    runs: admin ? await lastRuns(dbRead(c.env.DB), 7) : [],
  });
});

alertsRoutes.put("/me/alerts", async (c) => {
  if (viaAiToken(c)) return c.json({ error: "Change your alerts in the ERP, not through the AI." }, 403);
  const u = c.get("user");
  const p = parseSwitchInput(parseJsonOrNull(await c.req.text()));
  if (!p.ok) return c.json({ error: p.error }, 400);
  await setMyAlert(c.env.DB, u.id, p.type, p.on);
  await audit(c, { action: "ai_connector.my_alert", entityType: "ai_connector", entityId: u.id, summary: `${u.name} turned ${p.on ? "on" : "off"} their own alert: ${p.type}` });
  return c.json({ type: p.type, mine: p.on });
});

alertsRoutes.put("/admin/alerts", superAdminOnly, async (c) => {
  if (viaAiToken(c)) return c.json({ error: "Change alerts in the ERP, not through the AI." }, 403);
  const u = c.get("user");
  const p = parseSwitchInput(parseJsonOrNull(await c.req.text()));
  if (!p.ok) return c.json({ error: p.error }, 400);
  const before = await alertSwitches(dbRead(c.env.DB));
  const after = await setAlertSwitch(c.env.DB, p.type, p.on, u.id);
  await audit(c, { action: "ai_connector.alert_type", entityType: "ai_connector", entityId: p.type, summary: `${u.name} switched the ${p.type} alert ${p.on ? "on" : "off"} for the company`, meta: { before: before[p.type], after: after[p.type] } });
  return c.json({ type: p.type, on: after[p.type] });
});

/** A manual run is refused unless it is a person (not an AI token) holding the run secret: null when allowed. */
export function denyRun(c: Context<HonoEnv>): Response | null {
  if (viaAiToken(c)) return c.json({ error: "AI Connector tokens cannot run this." }, 403);
  const expected = runSecret(c.env);
  if (expected.length < 16) return c.json({ error: "The manual run is not set up (no run secret)." }, 503);
  if (!timingSafeEqualStr(c.req.header(ALERTS_RUN_HEADER) ?? "", expected)) return c.json({ error: "Forbidden." }, 403);
  return null;
}

alertsRoutes.post("/admin/alerts/run", superAdminOnly, async (c) => {
  const denied = denyRun(c);
  if (denied) return denied;
  const dryRun = c.req.query("dryRun") === "1";
  let ctx: unknown;
  try {
    ctx = c.executionCtx;
  } catch {
    ctx = undefined;
  }
  const r = await runOwnerAlerts(c.env, ctx, Date.now(), { dryRun, anyHour: true });
  if (!dryRun) await audit(c, { action: "ai_connector.alerts_run", entityType: "ai_connector", entityId: r.day, summary: `Alerts run by hand: ${r.sent} sent to ${r.done} people`, meta: { ...r, limit: ALERTS_CONFIG.maxPerPersonPerDay } });
  return c.json(r);
});

alertsRoutes.get("/me/weekly-report", async (c) => {
  const admin = isSuperAdmin(c);
  const rows = await latestReports(c.env.DB, admin ? 8 : 1);
  return c.json({ full: admin, reports: rows.map((r) => reportFor(r, admin)) });
});

alertsRoutes.post("/admin/weekly-report/run", superAdminOnly, async (c) => {
  const denied = denyRun(c);
  if (denied) return denied;
  const week = c.req.query("week") ?? null;
  const r = await runWeeklyReport(c.env.DB, Date.now(), week);
  if (!r.ok) return c.json({ error: r.error }, 400);
  if (r.created) await audit(c, { action: "ai_connector.weekly_report", entityType: "ai_connector", entityId: r.id, summary: `Weekly AI report for the week of ${r.id} built by hand` });
  return c.json(r);
});
