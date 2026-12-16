import { Hono } from "hono";
import type { Env } from "../types";
import { audit } from "../services/audit";
import { applySwitchList, presetSwitches, readPlan, validateSwitchList, type Preset, type SwitchSet } from "../services/mcp-switch-plan";
import { adminOnly, ownLoginOnly } from "./mcp";

type HonoEnv = { Bindings: Env };

/** System › AI Connector endpoints of the write work area, mounted at /api/mcp-admin by routes/mcpAdmin.ts. */
export const writeRoutes = new Hono<HonoEnv>();

const PRESETS: readonly Preset[] = ["read", "everyday", "full"];

writeRoutes.use("/admin/switch-plan", ownLoginOnly, adminOnly);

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
