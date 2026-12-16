import { Hono } from "hono";
import type { Env } from "../types";
import { audit } from "../services/audit";
import { applySwitchList, presetSwitches, readPlan, validateSwitchList, type Preset, type SwitchSet } from "../services/mcp-switch-plan";
import { listAiChanges } from "../services/mcp-undo";
import { adminOnly, callerOf, ordinarySession, ownLoginOnly, proposeUndoAs, superAdminOnly } from "./mcp";

type HonoEnv = { Bindings: Env };

/** System › AI Connector endpoints of the write work area, mounted at /api/mcp-admin by routes/mcpAdmin.ts. */
export const writeRoutes = new Hono<HonoEnv>();

const PRESETS: readonly Preset[] = ["read", "everyday", "full"];

writeRoutes.use("/admin/switch-plan", superAdminOnly);

writeRoutes.get("/admin/switch-plan", async (c) => {
  return c.json({ success: true, data: await readPlan(c.env.DB) });
});

writeRoutes.post("/admin/switch-plan", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { preset?: unknown; switches?: unknown; main?: unknown };
  if (body.main !== undefined && typeof body.main !== "boolean") return c.json({ success: false, error: "main must be true or false" }, 400);
  let list: SwitchSet[];
  let main = body.main as boolean | undefined;
  if (body.preset !== undefined) {
    if (!PRESETS.includes(body.preset as Preset)) return c.json({ success: false, error: "preset must be read, everyday or full" }, 400);
    list = presetSwitches(body.preset as Preset);
    if (main === undefined && body.preset !== "read") main = true;
  } else {
    const v = validateSwitchList(body.switches);
    if (!v.ok) return c.json({ success: false, error: v.error }, 400);
    list = v.list;
  }
  const changes = await applySwitchList(c.env.DB, list, main);
  for (const ch of changes) {
    await audit(c, { action: "ai_connector.switch", entityType: "ai_connector", entityId: ch.key, summary: `${ch.label} turned ${ch.to ? "on" : "off"}`, meta: { before: { [ch.label]: ch.from }, after: { [ch.label]: ch.to } } });
  }
  return c.json({ success: true, data: { changed: changes.length, plan: await readPlan(c.env.DB) } });
});

const UNDO_OWN_LOGIN = "Undo AI changes signed in with your own staff account, not through the AI Connector or as another user.";

writeRoutes.get("/me/ai-changes", async (c) => {
  if (!ordinarySession(c)) return c.json({ error: UNDO_OWN_LOGIN }, 403);
  return c.json({ items: await listAiChanges(c.env.DB, c.get("user"), c.req.query("all") === "1") });
});

writeRoutes.post("/me/ai-changes/:id/undo", async (c) => {
  if (!ordinarySession(c)) return c.json({ error: UNDO_OWN_LOGIN }, 403);
  const r = await proposeUndoAs(callerOf(c), c.get("user").id, c.req.param("id"));
  return r.ok ? c.json({ ok: true, approvalId: r.approvalId, message: r.text }, 202) : c.json({ error: r.text }, r.status as 400);
});
