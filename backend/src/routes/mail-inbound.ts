import { Hono, type Context } from "hono";
import type { Env } from "../types";
import { ingestInboundEmail, knownInboundMessageIds, type InboundEmailPayload } from "./mail-center";
import { checkRateLimit, clientIp } from "../middleware/rateLimit";
import { MAIL_SYNC_KNOWN_MAX, readMailSyncState, reportMailSync } from "../lib/mail-sync-state";

const app = new Hono<{ Bindings: Env }>();

export const MAX_INBOUND_BYTES = 25 * 1024 * 1024;
const MAX_CONTROL_BYTES = 512 * 1024;

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function refuseUnlessSyncJob(c: Context<{ Bindings: Env }>): Promise<Response | null> {
  const secret = c.env.MAIL_INBOUND_SECRET ?? "";
  if (secret.length < 16) {
    return c.json({ error: "inbound mail not configured" }, 503);
  }
  const provided = c.req.header("x-mail-secret") ?? "";
  if (!timingSafeEqual(provided, secret)) {
    return (await checkRateLimit(c, "mail-inbound-auth", clientIp(c), 20, 900)) ?? c.json({ error: "Unauthorized" }, 401);
  }
  return null;
}

async function readJsonBody<T>(c: Context<{ Bindings: Env }>, maxBytes: number): Promise<{ body: T } | { refusal: Response }> {
  if (Number(c.req.header("content-length") ?? 0) > maxBytes) {
    return { refusal: c.json({ error: "payload too large" }, 413) };
  }
  const raw = await c.req.text().catch(() => "");
  if (raw.length > maxBytes) {
    return { refusal: c.json({ error: "payload too large" }, 413) };
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== "object") {
    return { refusal: c.json({ error: "invalid payload" }, 400) };
  }
  return { body: parsed as T };
}

app.post("/", async (c) => {
  const refused = await refuseUnlessSyncJob(c);
  if (refused) return refused;
  const read = await readJsonBody<InboundEmailPayload>(c, MAX_INBOUND_BYTES);
  if ("refusal" in read) return read.refusal;

  const result = await ingestInboundEmail(c.env.DB, read.body, c.env);
  if (!result.ok) {
    return c.json(result, 400);
  }
  return c.json(result);
});

app.post("/known", async (c) => {
  const refused = await refuseUnlessSyncJob(c);
  if (refused) return refused;
  const read = await readJsonBody<{ items?: unknown }>(c, MAX_CONTROL_BYTES);
  if ("refusal" in read) return read.refusal;
  const items = Array.isArray(read.body.items) ? read.body.items : [];
  if (items.length > MAIL_SYNC_KNOWN_MAX) {
    return c.json({ error: `at most ${MAIL_SYNC_KNOWN_MAX} items per request` }, 400);
  }
  const clean = items
    .map((it) => {
      const o = (it ?? {}) as { messageId?: unknown; recipients?: unknown };
      return {
        messageId: typeof o.messageId === "string" ? o.messageId : "",
        recipients: Array.isArray(o.recipients) ? o.recipients.filter((r): r is string => typeof r === "string") : [],
      };
    })
    .filter((it) => it.messageId);
  return c.json({ known: await knownInboundMessageIds(c.env.DB, clean) });
});

app.post("/sync-state", async (c) => {
  const refused = await refuseUnlessSyncJob(c);
  if (refused) return refused;
  const read = await readJsonBody<{ account?: unknown }>(c, MAX_CONTROL_BYTES);
  if ("refusal" in read) return read.refusal;
  const account = typeof read.body.account === "string" ? read.body.account : "";
  if (!account.trim()) return c.json({ error: "account is required" }, 400);
  return c.json(await readMailSyncState(c.env.DB, account));
});

app.post("/sync-report", async (c) => {
  const refused = await refuseUnlessSyncJob(c);
  if (refused) return refused;
  const read = await readJsonBody<{ account?: unknown; ok?: unknown; error?: unknown; failed?: unknown }>(c, MAX_CONTROL_BYTES);
  if ("refusal" in read) return read.refusal;
  const account = typeof read.body.account === "string" ? read.body.account : "";
  if (!account.trim()) return c.json({ error: "account is required" }, 400);
  await reportMailSync(
    c.env.DB,
    {
      account,
      ok: read.body.ok === true,
      error: typeof read.body.error === "string" ? read.body.error : null,
      failed: Array.isArray(read.body.failed) ? read.body.failed : null,
    },
    new Date(),
  );
  return c.json({ ok: true });
});

export default app;
