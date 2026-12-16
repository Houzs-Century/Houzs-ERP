import { Hono } from "hono";
import type { Env } from "../types";

type HonoEnv = { Bindings: Env };

/** System › AI Connector endpoints of the alerts work area, mounted at /api/mcp-admin by routes/mcpAdmin.ts. */
export const alertsRoutes = new Hono<HonoEnv>();
