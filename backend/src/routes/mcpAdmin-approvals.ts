import { Hono } from "hono";
import type { Context } from "hono";
import type { Env } from "../types";
import { audit } from "../services/audit";
import { approvalCounts, approvalHistory, BULK_MAX, bulkDecide, bulkIds, filterOf, whyNotWaiting } from "../services/mcp-approvals";
import { BULK_CONTINUE_MS } from "../services/mcp-bulk-store";
import { openBulkChange, pendingFileRow, takeAwaitingApproval } from "../services/mcp-store";
import { servableFile } from "../services/mcp-file-checks";
import { activeDelegationOf, decideAsDelegate, decisionsForOwner, delegatedWaiting, delegationsToMe, startDelegation, stopDelegation, type AuditFn, type Colleague } from "../services/mcp-delegation";
import { everyoneApprovals, isSuperAdmin, stopOthers, SUPER_ADMIN_ONLY } from "../services/mcp-approval-oversight";
import { postPersonalNotice } from "../services/personalNotice";
import { adminOnly, callerOf, continueBulkAs, moneySightOf, retryChangeAs, runApprovedRow } from "./mcp";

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
  const items = all.filter((it) => filterOf(it.state) === raw);
  const u = c.get("user");
  const requestedBy = { name: u.name, login: u.email };
  return c.json({ items: items.map((it) => ({ ...it, requestedBy })), counts: approvalCounts(all) });
});

/**
 * The file one of the person's own AI cards carries, so they SEE the photo before they approve it. The bytes are
 * still only in the pending row: nothing has reached the ERP yet, so no other endpoint can show them. Served only
 * to the person the card belongs to, on their own staff login, and only as what the content itself is: the stored
 * type is never echoed back, or a card could serve a page from the ERP's own origin (owner 2026-12-24).
 */
approvalsRoutes.get("/me/approvals/:id/file", async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  const row = await pendingFileRow(c.env.DB, c.req.param("id"), c.get("user").id);
  if (!row) return c.json({ error: "That card has no file, or it is not yours." }, 404);
  const file = servableFile(row.b64, row.fileName);
  if ("problem" in file) return c.json({ error: file.problem }, file.status);
  return new Response(file.bytes, {
    headers: {
      "content-type": file.mime,
      "content-disposition": `inline; filename="${file.name}"`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    },
  });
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
        return typeof r?.payload_json === "string" && /"(attach|typed)"\s*:\s*\{/.test(r.payload_json);
      },
      take: (id, outcome) => takeAwaitingApproval(db, id, u.id, outcome),
      why: async (id) => whyNotWaiting(await db.prepare("SELECT user_id, outcome, expires_at FROM mcp_pending_actions WHERE id = ?").bind(id).first<Record<string, unknown>>(), u.id, Date.now()),
      run: (row) => runApprovedRow(callerOf(c), u.id, row),
      rejected: (id, summary) =>
        audit(c, { action: "ai_connector.write_rejected", entityType: "ai_connector", entityId: id, summary: `${u.name} rejected an AI change on the approval list (bulk): ${summary}`.slice(0, 500), meta: { via: "ai-connector", confirmationId: id, bulk: true } }),
    },
    ids,
    body.decision,
  );
  return c.json({ results, done: results.filter((r) => r.ok).length, total: results.length });
});

approvalsRoutes.post("/me/approvals/:id/continue", async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  const u = c.get("user");
  const row = await openBulkChange(c.env.DB, c.req.param("id"), u.id, Date.now() - BULK_CONTINUE_MS);
  if (!row) return c.json({ error: "Nothing to continue: this change has ended, is not yours, or was approved more than a day ago. Look at it under Done." }, 404);
  const r = await continueBulkAs(callerOf(c), u.id, row);
  return r.ok ? c.json({ ok: true, done: !r.more, message: r.text, more: !!r.more }) : c.json({ error: r.text }, (r.status >= 400 && r.status < 600 ? r.status : 400) as 400);
});

approvalsRoutes.post("/me/approvals/:id/retry", async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  const r = await retryChangeAs(callerOf(c), c.get("user").id, c.req.param("id"));
  return r.ok ? c.json({ ok: true, message: r.text, approvalId: r.approvalId ?? null }) : c.json({ error: r.text }, (r.status >= 400 && r.status < 600 ? r.status : 400) as 400);
});

function auditFor(c: Context<HonoEnv>): AuditFn {
  return (e) => audit(c, { action: e.action, entityType: "ai_connector", entityId: e.entityId, summary: e.summary.slice(0, 500), meta: { via: "ai-connector", ...e.meta } });
}

async function nameOf(db: Env["DB"], id: number): Promise<string> {
  const r = await db.prepare("SELECT name FROM users WHERE id = ?").bind(id).first<Record<string, unknown>>();
  return typeof r?.name === "string" ? r.name : "";
}

const COLLEAGUE_SQL = "SELECT u.id, u.name FROM users u JOIN mcp_access a ON a.user_id = u.id WHERE u.status = 'active'";

async function colleague(db: Env["DB"], id: number): Promise<Colleague | null> {
  const r = await db.prepare(`${COLLEAGUE_SQL} AND u.id = ?`).bind(id).first<Record<string, unknown>>();
  return r ? { id: Number(r.id), name: String(r.name ?? ""), usable: true } : null;
}

approvalsRoutes.get("/me/delegation", async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  const db = c.env.DB;
  const me = c.get("user").id;
  const now = Date.now();
  const mine = await activeDelegationOf(db, me, now);
  const toMe = await delegationsToMe(db, me, now);
  const decisions = await decisionsForOwner(db, me, now);
  const names = new Map<number, string>();
  const named = async (id: number) => names.get(id) ?? (names.set(id, await nameOf(db, id)), names.get(id) ?? "");
  return c.json({
    active: mine ? { id: mine.id, delegateId: mine.delegateId, delegateName: await named(mine.delegateId), endsAt: mine.endsAt, note: mine.note, startsAt: mine.startsAt } : null,
    forOthers: await Promise.all(toMe.map(async (d) => ({ ownerId: d.ownerId, ownerName: await named(d.ownerId), endsAt: d.endsAt, note: d.note }))),
    decisions: await Promise.all(decisions.map(async (d) => ({ ...d, delegateName: await named(d.delegateId) }))),
  });
});

approvalsRoutes.get("/me/delegation/colleagues", async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  const q = (c.req.query("q") ?? "").trim().toLowerCase().slice(0, 60);
  const r = await c.env.DB.prepare(`${COLLEAGUE_SQL} AND u.id <> ? AND lower(u.name) LIKE ? ORDER BY u.name LIMIT 20`)
    .bind(c.get("user").id, `%${q.replace(/[%_\\]/g, "")}%`)
    .all<Record<string, unknown>>();
  return c.json({ colleagues: r.results.map((x) => ({ id: Number(x.id), name: String(x.name ?? "") })) });
});

approvalsRoutes.post("/me/delegation", async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  const db = c.env.DB;
  const args = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const r = await startDelegation({ db, audit: auditFor(c), colleague: (id) => colleague(db, id) }, c.get("user").id, args, Date.now());
  return r.ok ? c.json({ ok: true, delegation: r.delegation }) : c.json({ error: r.error }, r.status as 400);
});

approvalsRoutes.post("/me/delegation/:id/stop", async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  const r = await stopDelegation({ db: c.env.DB, audit: auditFor(c) }, c.get("user").id, c.req.param("id"), Date.now());
  return r.ok ? c.json({ ok: true }) : c.json({ error: r.error }, r.status as 400);
});

approvalsRoutes.get("/me/approvals/delegated", async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  const u = c.get("user");
  const db = c.env.DB;
  return c.json({ items: await delegatedWaiting(db, u, moneySightOf(u), (id) => nameOf(db, id), Date.now()) });
});

approvalsRoutes.post("/me/approvals/delegated/:id/:decision{approve|reject}", async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  const u = c.get("user");
  const db = c.env.DB;
  const decision = c.req.param("decision") === "approve" ? "approve" : "reject";
  const o = await decideAsDelegate(
    {
      db,
      take: (ownerId, id, outcome) => takeAwaitingApproval(db, id, ownerId, outcome),
      run: (row, ownerId) => runApprovedRow(callerOf(c), u.id, row, undefined, ownerId),
      audit: auditFor(c),
    },
    u,
    c.req.param("id"),
    decision,
    Date.now(),
  );
  return o.ok ? c.json({ ok: true, done: decision === "approve", message: o.text }) : c.json({ error: o.text }, (o.status >= 400 && o.status < 600 ? o.status : 400) as 400);
});

approvalsRoutes.get("/me/approvals/everyone", adminOnly, async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  if (!isSuperAdmin(c.get("user"))) return c.json({ error: SUPER_ADMIN_ONLY }, 403);
  const db = c.env.DB;
  return c.json({ items: await everyoneApprovals(db, (id) => nameOf(db, id), Date.now()), me: c.get("user").id });
});

approvalsRoutes.post("/me/approvals/everyone/:id/stop", adminOnly, async (c) => {
  if (!ownLogin(c)) return c.json({ error: OWN_LOGIN_ONLY }, 403);
  const r = await stopOthers(
    {
      db: c.env.DB,
      audit: (e) => audit(c, { action: "ai_connector.write_stopped", entityType: "ai_connector", entityId: e.entityId, summary: e.summary, meta: { via: "ai-connector", ...e.meta } }),
      notify: (ownerId, title, body) => postPersonalNotice(c.env, { userIds: [ownerId], category: "WARNING", title, body, source: "ai_connector.stop", expiresDays: 7 }),
    },
    c.get("user"),
    c.req.param("id"),
    Date.now(),
  );
  return r.ok ? c.json({ ok: true }) : c.json({ error: r.error }, r.status as 400);
});
