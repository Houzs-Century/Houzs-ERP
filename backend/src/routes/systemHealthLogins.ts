import { Hono } from "hono";
import type { Env } from "../types";
import { failedLoginsSummary } from "../services/failedLogins";

const app = new Hono<{ Bindings: Env }>();

app.get("/logins", async (c) => {
  try {
    return c.json({ ok: true, ...(await failedLoginsSummary(c.env)) });
  } catch (e) {
    console.error("[health/logins]", e);
    return c.json({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});

export default app;
