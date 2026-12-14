import { Hono } from "hono";
import type { Context } from "hono";
import type { Env } from "../types";
import { checkRateLimit, visitorIp } from "../middleware/rateLimit";
import { resolveRegionShareToken, type ShareRegion } from "../services/regionShare";
import {
  TOKEN_RE,
  exportWindowFromQuery,
  listPlanFiles,
  listShareEvents,
  listShareExportRows,
  logShareExport,
  readScheduleReference,
  resolveShareEvent,
  streamPlanFile,
  streamScheduleFile,
  type PlanKind,
  type ShareScope,
} from "../services/shareCalendar";

/**
 * Every confirmed event held in a region's states, reachable without a login:
 * the Sabah/Sarawak transporter's link, whoever the contractor is. The token is
 * the credential; the states come off the token's region, never the request,
 * and every read re-applies them. Booth number, Display Floor Plan, Stock Out
 * Transfer Record and the Setup & Dismantle Schedule Reference (screenshots
 * and remark) only; no money.
 */
export const publicRegionCalendar = new Hono<{ Bindings: Env }>();

const READ_MAX = 300;
const WINDOW_SEC = 900;

type Ctx = Context<{ Bindings: Env }>;
type Gate = { token: string; region: ShareRegion; scope: ShareScope };

function unknownLink(c: Ctx) {
  return c.json(
    { error: "unknown_link", message: "This link is not valid. Please ask Houzs for a current link." },
    404
  );
}

function unknownEvent(c: Ctx) {
  return c.json({ error: "unknown_event", message: "This event is not on your schedule." }, 404);
}

async function gate(c: Ctx): Promise<Gate | Response> {
  const token = (c.req.param("token") ?? "").trim();
  if (!TOKEN_RE.test(token)) return unknownLink(c);
  const limited = await checkRateLimit(c, "region_share_read", visitorIp(c), READ_MAX, WINDOW_SEC);
  if (limited) return limited;
  const region = await resolveRegionShareToken(c.env, token);
  if (!region) return unknownLink(c);
  return { token, region, scope: { column: "state", values: region.states } };
}

async function gateEvent(c: Ctx): Promise<{ projectId: number } | Response> {
  const g = await gate(c);
  if (g instanceof Response) return g;
  const projectId = await resolveShareEvent(c.env, g.scope, c.req.param("eventId") ?? "");
  if (projectId === null) return unknownEvent(c);
  return { projectId };
}

publicRegionCalendar.get("/:token", async (c) => {
  const g = await gate(c);
  if (g instanceof Response) return g;
  const events = await listShareEvents(c.env, g.scope);
  return c.json({ region: g.region.label, events });
});

async function listFiles(c: Ctx, kind: PlanKind) {
  const g = await gateEvent(c);
  if (g instanceof Response) return g;
  const files = await listPlanFiles(c.env, g.projectId, kind);
  return c.json({ files });
}

async function streamFile(c: Ctx, kind: PlanKind) {
  const g = await gateEvent(c);
  if (g instanceof Response) return g;
  const res = await streamPlanFile(c.env, g.projectId, c.req.param("fileId") ?? "", kind, c.req.query("download") === "1");
  return res ?? c.json({ error: "not_found" }, 404);
}

publicRegionCalendar.get("/:token/events/:eventId/floorplan", (c) => listFiles(c, "display"));
publicRegionCalendar.get("/:token/events/:eventId/floorplan/:fileId", (c) => streamFile(c, "display"));
publicRegionCalendar.get("/:token/events/:eventId/stockout", (c) => listFiles(c, "stockout"));
publicRegionCalendar.get("/:token/events/:eventId/stockout/:fileId", (c) => streamFile(c, "stockout"));

publicRegionCalendar.get("/:token/events/:eventId/schedule", async (c) => {
  const g = await gate(c);
  if (g instanceof Response) return g;
  const projectId = await resolveShareEvent(c.env, g.scope, c.req.param("eventId") ?? "");
  if (projectId === null) return unknownEvent(c);
  return c.json(await readScheduleReference(c.env, g.scope, projectId));
});
publicRegionCalendar.get("/:token/events/:eventId/schedule/:fileId", async (c) => {
  const g = await gateEvent(c);
  if (g instanceof Response) return g;
  const res = await streamScheduleFile(c.env, g.projectId, c.req.param("fileId") ?? "", c.req.query("download") === "1");
  return res ?? c.json({ error: "not_found" }, 404);
});

publicRegionCalendar.get("/:token/export", async (c) => {
  const g = await gate(c);
  if (g instanceof Response) return g;
  const w = exportWindowFromQuery(c.req.query("month"), c.req.query("year"));
  if ("error" in w) return c.json({ error: "bad_window", message: w.error }, 400);
  const rows = await listShareExportRows(c.env, g.scope, false, w.window);
  await logShareExport(c.env, "state", g.region.key, g.token, visitorIp(c), rows.length);
  return c.json({ region: g.region.label, generatedAt: new Date().toISOString(), rows });
});
