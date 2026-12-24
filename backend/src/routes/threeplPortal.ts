/**
 * company-scope-file: every route here is scoped by the 3PL session, never by the request. The bearer token resolves
 * (services/threepl/session.ts resolveSession) to ONE person of ONE 3PL company in ONE company, and every read and
 * write below binds that company_id and threepl_company_id from the session. The sign-in routes read by email only,
 * and email is unique across companies (migration 20261216T1100_scm_threepl_logins.sql).
 */
import { Hono, type Context, type Next } from "hono";
import type { Env } from "../types";
import { dbFor, type Db } from "../services/threepl/db";
import {
  changePassword, readLink, requestReset, resolveSession, settleReset, signIn, signOut, useLink, type ThreeplUser,
} from "../services/threepl/session";
import { RESET_LINK_HOURS } from "../services/threepl/credentials";
import { listDeliveries } from "../services/threepl/deliveries";
import { setDeliveryDate } from "../services/threepl/set-date";
import { deliveryOrderForThreepl } from "../services/threepl/do-pdf";
import { sendThreeplLink } from "../services/threepl/mail";

type Vars = { tdb: Db; threepl: ThreeplUser; token: string };
type Ctx = Context<{ Bindings: Env; Variables: Vars }>;

const app = new Hono<{ Bindings: Env; Variables: Vars }>();

const bearer = (c: Ctx): string => {
  const h = c.req.header("Authorization") || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
};
const ipOf = (c: Ctx): string | null => (c.req.header("CF-Connecting-IP") || "").trim().slice(0, 64) || null;
const agentOf = (c: Ctx): string | null => c.req.header("User-Agent") ?? null;

async function body(c: Ctx): Promise<Record<string, unknown>> {
  try {
    const b: unknown = await c.req.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const meOf = (u: ThreeplUser) => ({ user: { id: u.id, name: u.name, email: u.email }, threepl: { id: u.threeplId, name: u.threeplName } });

app.use("*", async (c, next) => {
  c.set("tdb", dbFor(c.env));
  c.header("Cache-Control", "no-store");
  await next();
});

app.post("/auth/login", async (c) => {
  const b = await body(c);
  const out = await signIn(c.get("tdb"), { email: b.email, password: b.password, ip: ipOf(c), userAgent: agentOf(c) });
  if (!out.ok) return c.json({ error: out.error }, out.status);
  return c.json({ token: out.token, expiresAt: out.expiresAt, me: meOf(out.user) });
});

app.post("/auth/link", async (c) => {
  const b = await body(c);
  const who = await readLink(c.get("tdb"), typeof b.token === "string" ? b.token : "");
  if (!who) return c.json({ error: "This link is no longer valid. Ask for a new one." }, 404);
  return c.json(who);
});

app.post("/auth/link/use", async (c) => {
  const b = await body(c);
  const out = await useLink(c.get("tdb"), { token: typeof b.token === "string" ? b.token : "", password: b.password, ip: ipOf(c), userAgent: agentOf(c) });
  if (!out.ok) return c.json({ error: out.error }, out.status);
  return c.json(out.session
    ? { email: out.email, token: out.session.token, expiresAt: out.session.expiresAt, me: meOf(out.session.user) }
    : { email: out.email });
});

app.post("/auth/forgot", async (c) => {
  const b = await body(c);
  const env = c.env;
  const db = c.get("tdb");
  const ip = ipOf(c);
  const work = (async () => {
    const ask = await requestReset(db, { email: b.email, ip });
    if (!ask) return;
    const threeplName = await db.query(`SELECT t.name FROM scm.threepl_users u JOIN scm.threepl_companies t ON t.id = u.threepl_company_id WHERE u.id = $1 AND u.company_id = $2`, [ask.userId, ask.companyId]);
    const sent = await sendThreeplLink(env, {
      to: ask.email, name: ask.name, threeplName: String(threeplName[0]?.name ?? ""), companyId: ask.companyId,
      token: ask.token, kind: "reset", hours: RESET_LINK_HOURS,
    });
    await settleReset(db, ask.askId, sent.status === "sent", sent.status === "sent" ? null : sent.reason);
  })().catch((e: unknown) => console.error("[threepl] forgot failed:", e instanceof Error ? e.message.slice(0, 200) : "unknown"));
  try { c.executionCtx.waitUntil(work); } catch { await work; }
  return c.json({ ok: true });
});

async function signedIn(c: Ctx, next: Next) {
  const token = bearer(c);
  const user = token ? await resolveSession(c.get("tdb"), token) : null;
  if (!user) return c.json({ error: "Please sign in again." }, 401);
  c.set("threepl", user);
  c.set("token", token);
  await next();
}

app.get("/auth/me", signedIn, (c) => c.json(meOf(c.get("threepl"))));

app.post("/auth/logout", async (c) => {
  await signOut(c.get("tdb"), bearer(c));
  return c.json({ ok: true });
});

app.post("/auth/password", signedIn, async (c) => {
  const b = await body(c);
  const out = await changePassword(c.get("tdb"), c.get("threepl"), { current: b.current, next: b.next, ip: ipOf(c), userAgent: agentOf(c) });
  if (!out.ok) return c.json({ error: out.error }, out.status);
  return c.json({ token: out.token, expiresAt: out.expiresAt });
});

app.get("/deliveries", signedIn, async (c) => c.json({ rows: await listDeliveries(c.get("tdb"), c.get("threepl")) }));

app.post("/deliveries/date", signedIn, async (c) => {
  const b = await body(c);
  const out = await setDeliveryDate(c.env, c.get("tdb"), { ...c.get("threepl"), ip: ipOf(c) }, { key: b.key, date: b.date });
  if (!out.ok) return c.json({ error: out.error }, out.status);
  return c.json(out);
});

app.get("/deliveries/:key/pdf", signedIn, async (c) => {
  const work = deliveryOrderForThreepl(c.env, c.get("tdb"), c.get("threepl"), c.req.param("key") ?? "");
  try { c.executionCtx.waitUntil(work); } catch { await work; }
  const out = await work;
  if (!out.ok) return c.json({ error: out.error }, out.status);
  return c.body(out.bytes, 200, { "Content-Type": "application/pdf" });
});

export default app;
