import { Hono } from "hono";
import type { Context } from "hono";
import type { Env } from "../types";
import { audit } from "../services/audit";
import { approvalCounts, approvalHistory, BULK_MAX, bulkDecide, bulkIds } from "../services/mcp-approvals";
import { takeAwaitingApproval } from "../services/mcp-store";
import { callerOf, runApprovedAction } from "./mcp";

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

approvalsRoutes.post("/me/approvals/bulk", async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  const body = (await c.req.json().catch(() => ({}))) as { ids?: unknown; decision?: unknown };
  const ids = bulkIds(body.ids);
  if (!ids) return c.json({ error: `Send ids: 1 to ${BULK_MAX} changes from your approval list.` }, 400);
  if (body.decision !== "approve" && body.decision !== "reject") return c.json({ error: "decision must be approve or reject" }, 400);
  const u = c.get("user");
  const db = c.env.DB;
  const results = await bulkDecide(
    {
      attachOf: async (id) => {
        const r = await db.prepare("SELECT payload_json FROM mcp_pending_actions WHERE id = ? AND user_id = ?").bind(id, u.id).first<Record<string, unknown>>();
        return typeof r?.payload_json === "string" && /"attach"\s*:\s*\{/.test(r.payload_json);
      },
      take: (id, outcome) => takeAwaitingApproval(db, id, u.id, outcome),
      run: (row) => runApprovedAction(callerOf(c), u.id, row),
      rejected: (id, summary) =>
        audit(c, { action: "ai_connector.write_rejected", entityType: "ai_connector", entityId: id, summary: `${u.name} rejected an AI change on the approval list (bulk): ${summary}`.slice(0, 500), meta: { via: "ai-connector", confirmationId: id, bulk: true } }),
    },
    ids,
    body.decision,
  );
  return c.json({ results, done: results.filter((r) => r.ok).length, total: results.length });
});
