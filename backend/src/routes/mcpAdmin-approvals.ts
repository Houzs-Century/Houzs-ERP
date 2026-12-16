import { Hono } from "hono";
import type { Context } from "hono";
import type { Env } from "../types";
import { approvalCounts, approvalHistory } from "../services/mcp-approvals";

type HonoEnv = { Bindings: Env };

/** System › AI Connector endpoints of the approvals work area, mounted at /api/mcp-admin by routes/mcpAdmin.ts. */
export const approvalsRoutes = new Hono<HonoEnv>();

const OWN_LOGIN_ONLY = "Approve AI changes signed in with your own staff account, not through the AI Connector or as another user.";

/** The person's own staff login: not an MCP token, not a session from another origin, not a view-as session. */
export function ownLogin(c: Context<HonoEnv>): boolean {
  return !c.get("sessionOrigin") && !c.get("user").impersonator;
}

const FILTERS = ["waiting", "done", "rejected", "expired"] as const;
type Filter = (typeof FILTERS)[number];
const isFilter = (v: string): v is Filter => (FILTERS as readonly string[]).includes(v);

approvalsRoutes.get("/me/approvals/list", async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  const raw = c.req.query("state") ?? "waiting";
  if (!isFilter(raw)) return c.json({ error: `state must be one of ${FILTERS.join(", ")}` }, 400);
  const all = await approvalHistory(c.env.DB, c.get("user").id, Date.now());
  const items = all.filter((it) => (raw === "done" ? it.state === "done" || it.state === "failed" : it.state === raw));
  return c.json({ items, counts: approvalCounts(all) });
});
