import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../types";
import type { AuthUser } from "../services/auth";
import { checkRateLimit } from "../middleware/rateLimit";

const app = new Hono<{ Bindings: Env }>();

const MAX_BODY_BYTES = 64 * 1024;
const HUB_TIMEOUT_MS = 10_000;
const COMPANY_CODE = /^[A-Z0-9]{2,12}$/;
const RL_MAX = 60;
const RL_WINDOW_SEC = 600;

const whole = z.number().int().min(0);
const page = z.string().min(1).max(120).regex(/^(\/|phone:)/);
const device = z.enum(["phone", "desktop"]);
const requestsSchema = z.object({
  n: whole,
  over_1500: whole,
  over_2000: whole,
  failed_n: whole,
  slow: z.array(z.object({ page, device, path: z.string().min(1).max(120).regex(/^\//), slow_n: whole, failed_n: whole, worst_ms: whole })).max(50),
});
const partsSchema = z.object({
  server_ms: whole,
  network_ms: whole,
  code_ms: whole,
  slow_ms: whole,
  slow_server_ms: whole,
  slow_network_ms: whole,
  slow_code_ms: whole,
});
const bodySchema = z.object({
  requests: requestsSchema.optional(),
  rows: z
    .array(
      z.object({
        page,
        device,
        n: whole,
        total_ms: whole,
        worst_ms: whole,
        slow_n: whole,
        stuck_n: whole,
        parts: partsSchema.optional(),
      }),
    )
    .max(100),
}).refine((body) => body.rows.length > 0 || body.requests !== undefined);

async function forward(url: string, key: string, body: string): Promise<void> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
    });
    if (!res.ok) console.warn(`[page-speed] hub answered ${res.status}`);
  } catch (err) {
    console.warn("[page-speed] hub unreachable:", err instanceof Error ? err.message : String(err));
  }
}

app.post("/", async (c) => {
  const user = c.get("user") as AuthUser | undefined;
  if (!user) return c.json({ error: "Unauthorized" }, 401);
  if (!Number.isInteger(user.id) || user.id <= 0) return c.json({ error: "Page timings are for signed-in staff accounts." }, 403);

  const limited = await checkRateLimit(c, "page_speed", String(user.id), RL_MAX, RL_WINDOW_SEC);
  if (limited) return limited;

  const raw = await c.req.text();
  if (raw.length > MAX_BODY_BYTES) return c.json({ error: "Payload too large" }, 413);

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const parsed = bodySchema.safeParse(parsedJson);
  if (!parsed.success) return c.json({ error: "Invalid page speed report" }, 400);

  const company = c.get("companyCode");
  const base = (c.env.IT_HUB_URL ?? "").trim().replace(/\/+$/, "");
  const secret = company && COMPANY_CODE.test(company) ? (c.env as unknown as Record<string, unknown>)[`IT_HUB_API_KEY_${company}`] : undefined;
  const key = typeof secret === "string" ? secret.trim() : "";
  if (!base || !key) {
    console.warn("[page-speed] hub not configured for this company");
    return c.body(null, 204);
  }

  const viewer = user.impersonator ?? user;
  const person = { key: String(viewer.id).slice(0, 60), name: (viewer.name ?? "").slice(0, 80) };
  c.executionCtx.waitUntil(forward(`${base}/api/v1/sys/page-speed`, key, JSON.stringify({ person, ...parsed.data })));
  return c.body(null, 204);
});

export default app;
