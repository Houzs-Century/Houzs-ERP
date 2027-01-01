import { Hono } from "hono";
import type { Env } from "../types";
import { requirePermission } from "../middleware/auth";
import { scrubError } from "../services/serviceHealth";
import { analyticsAccount, readServerCalls } from "../services/serverCalls";

const app = new Hono<{ Bindings: Env }>();

app.get("/perf", requirePermission("*"), async (c) => {
  const set = analyticsAccount(c.env);
  if ("needs" in set) return c.json({ configured: false as const, needs: set.needs });
  try {
    return c.json({ configured: true as const, ok: true as const, ...(await readServerCalls(set.account)) });
  } catch (e) {
    console.error("[health/perf]", e);
    const error = scrubError(e instanceof Error ? e.message : String(e)) ?? "Analytics Engine did not answer";
    return c.json({ configured: true as const, ok: false as const, error });
  }
});

export default app;
