import { Hono } from "hono";
import type { Env } from "../types";
import { requirePermission } from "../middleware/auth";
import { hasPermission } from "../services/permissions";
import { allowedCompanyIds } from "../scm/lib/companyScope";
import { ownEventSql, seesAllHistory } from "../services/own-history";

const app = new Hono<{ Bindings: Env }>();

const SORT_MAP: Record<string, string> = {
  created_at: "created_at",
  action: "action",
  actor_id: "actor_id",
  entity_type: "entity_type",
  id: "id",
};

app.get("/", requirePermission("settings.manage"), async (c) => {
  if (!hasPermission(c.get("user").permissions_set, "*")) {
    const mine = allowedCompanyIds(c) ?? [];
    const active = await c.env.DB.prepare("SELECT id FROM companies WHERE is_active = 1").all<{ id: number }>();
    if (!active.results.every((r) => mine.includes(Number(r.id)))) {
      return c.json({ error: "The change history covers every company, so it opens only for someone who works in all of them.", code: "all_companies_only" }, 403);
    }
  }
  const action = c.req.query("action");
  const entityType = c.req.query("entity_type");
  const entityId = c.req.query("entity_id");
  const actorId = c.req.query("actor_id");
  const page = Math.max(parseInt(c.req.query("page") || "1", 10), 1);
  const perPage = Math.min(parseInt(c.req.query("per_page") || "50", 10), 200);
  const offset = (page - 1) * perPage;

  const where: string[] = [];
  const binds: unknown[] = [];
  if (action) {
    where.push("action LIKE ?");
    binds.push(`${action}%`);
  }
  if (entityType) {
    where.push("entity_type = ?");
    binds.push(entityType);
  }
  if (entityId) {
    where.push("entity_id = ?");
    binds.push(entityId);
  }
  const user = c.get("user");
  const all = seesAllHistory(user);
  if (!all) {
    if (actorId && parseInt(actorId, 10) !== user.id) {
      return c.json({ error: "You can see only the changes you made yourself.", code: "own_changes_only" }, 403);
    }
    where.push(ownEventSql(""));
    binds.push(user.id);
  } else if (actorId) {
    where.push("actor_id = ?");
    binds.push(parseInt(actorId, 10));
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const sortExpr = SORT_MAP[c.req.query("sort_by") || ""] || "created_at";
  const sortDir =
    (c.req.query("sort_dir") || "desc").toLowerCase() === "asc" ? "ASC" : "DESC";
  const orderBy = `ORDER BY ${sortExpr} ${sortDir}, id DESC`;

  const total = await c.env.DB.prepare(
    `SELECT COUNT(*) AS count FROM audit_events ${whereSql}`,
  )
    .bind(...binds)
    .first<{ count: number }>();

  const rows = await c.env.DB.prepare(
    `SELECT id, created_at, actor_id, actor_email, action, entity_type, entity_id, summary, meta, ip, request_id
       FROM audit_events ${whereSql} ${orderBy} LIMIT ? OFFSET ?`,
  )
    .bind(...binds, perPage, offset)
    .all();

  return c.json({
    data: rows.results,
    page,
    per_page: perPage,
    total: total?.count || 0,
    own_only: !all,
  });
});

export default app;
