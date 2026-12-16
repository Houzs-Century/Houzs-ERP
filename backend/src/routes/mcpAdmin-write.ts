import { Hono } from "hono";
import type { Env } from "../types";

type HonoEnv = { Bindings: Env };

/** System › AI Connector endpoints of the write work area, mounted at /api/mcp-admin by routes/mcpAdmin.ts. */
export const writeRoutes = new Hono<HonoEnv>();
