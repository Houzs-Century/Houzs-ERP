import { Hono, type Context } from "hono";
import type { Env } from "../types";
import { getSupabaseService } from "../db/supabase";
import { activeCompanySql, allowedCompaniesSql, allowedCompanyIds, scopeToAllowedCompanies, scopeToCompany } from "../scm/lib/companyScope";
import { companyListOpen, mayRead, readSight, resolveRead, rowInScope, rowOpenTo, seesAllSales, shownColumns, stripForSight, type ReadTarget, type RowScopeDeps } from "../services/mcp-record-reads";
import { resolveSalesScopeIds } from "../scm/lib/salesScope";
import { getUserPhasesOnProject } from "../services/projects";
import type { AuthUser } from "../services/auth";
import { SHARED_TABLE_KEYS } from "./tableLayouts";
import { isMcpInner, MCP_INNER_HEADER } from "../services/mcp-inner";
import { isCostingDisplayEnabled } from "../scm/lib/costing-enabled";

/**
 * GET /api/record-reads/<slug>/<param>[/<param>]: the one record a catalogued write changes, read as the person
 * before the AI Connector proposes it (owner 2026-12-16: close the MCP coverage gaps). Only for writes with no
 * GET of their own; the reader runs the gates of the writes that name it, then the same company scope as the write.
 */
const app = new Hono<{ Bindings: Env }>();

type Row = Record<string, unknown>;
type Ctx = Context<{ Bindings: Env }>;

const NOT_FOUND = { error: "not_found", message: "No such record in your company, or it is not yours to open." };

async function readSb(c: Ctx, t: ReadTarget, keys: string[], userId: number): Promise<Row[]> {
  const sb = getSupabaseService(c.env, userId);
  let q = sb.from(t.table).select("*");
  t.cols.forEach((col, i) => {
    q = q.eq(col, keys[i]);
  });
  for (const col of t.live ?? []) q = q.is(col, null);
  if (t.scope === "owner") q = q.eq(t.ownerCol ?? "", userId);
  if (t.scope === "active") q = scopeToCompany(q, c);
  if (t.scope === "allowed" || (t.scope === "owner" && t.companyCol)) q = scopeToAllowedCompanies(q, c);
  const { data, error } = await q.limit(2);
  if (error) throw new Error(`record read ${t.table}: ${error.message}`);
  return data as Row[];
}

async function readSql(c: Ctx, t: ReadTarget, keys: string[], userId: number): Promise<Row[]> {
  const where = [...t.cols.map((col) => `${col} = ?`), ...(t.live ?? []).map((col) => `${col} IS NULL`)];
  const binds: unknown[] = [...keys];
  let scope = "";
  if (t.scope === "owner") {
    where.push(`${t.ownerCol} = ?`);
    binds.push(userId);
    if (t.companyCol && t.ownerIn === "active") scope = SHARED_TABLE_KEYS.has(keys[0]) ? "" : activeCompanySql(c, t.companyCol);
    else if (t.companyCol) scope = allowedCompaniesSql(c, t.companyCol);
  } else if (t.scope === "active" && !t.parent) scope = activeCompanySql(c, t.companyCol ?? "company_id");
  else if (t.scope === "allowed") scope = allowedCompaniesSql(c, t.companyCol ?? "company_id");
  const res = await c.env.DB.prepare(`SELECT * FROM ${t.table} WHERE ${where.join(" AND ")}${scope} LIMIT 2`)
    .bind(...binds)
    .all<Row>();
  let rows = res.results;
  if (t.scope === "allowedList") rows = rows.filter((r) => companyListOpen(r[t.companyCol ?? "target_company_ids"], allowedCompanyIds(c)));
  if (t.parent && rows.length === 1) {
    const parent = await c.env.DB.prepare(`SELECT id FROM ${t.parent.table} WHERE id = ?${activeCompanySql(c)}`)
      .bind(rows[0][t.parent.fk])
      .first();
    if (!parent) rows = [];
  }
  return rows;
}

function scopeDeps(c: Ctx, user: AuthUser): RowScopeDeps {
  return {
    salesScopeIds: () => resolveSalesScopeIds(getSupabaseService(c.env, user.id), c.env, user.id, seesAllSales(user)),
    projectVia: async (via, id) => (await c.env.DB.prepare(`SELECT ${via.fk} AS pid FROM ${via.table} WHERE id = ?`).bind(id).first<{ pid: unknown }>())?.pid,
    crewedOn: async (projectId) => (await getUserPhasesOnProject(c.env, projectId, user.id, user.name)).length > 0,
  };
}

async function read(c: Ctx) {
  if (!isMcpInner(c.req.header(MCP_INNER_HEADER))) return c.json({ error: "forbidden", message: "This page is only read by the AI Connector." }, 403);
  const user = c.get("user");
  const slug = c.req.param("slug") ?? "";
  const values = [c.req.param("a"), c.req.param("b")].filter((v): v is string => typeof v === "string");
  const hit = resolveRead(slug, values);
  if (!hit) return c.json(NOT_FOUND, 404);
  if (!mayRead(user, slug, hit.perm, hit.target.check)) return c.json({ error: "forbidden", message: "You may not open this record." }, 403);
  const rows = hit.target.db === "sb" ? await readSb(c, hit.target, hit.keys, user.id) : await readSql(c, hit.target, hit.keys, user.id);
  if (rows.length !== 1 || !rowOpenTo(user, hit.target.selfOr, rows[0])) return c.json(NOT_FOUND, 404);
  if (!(await rowInScope(user, hit.target.rowScope, rows[0], scopeDeps(c, user)))) return c.json(NOT_FOUND, 404);
  return c.json(stripForSight(shownColumns(hit.target, rows[0]), readSight(user, isCostingDisplayEnabled(c.env))));
}

app.get("/:slug/:a", read);
app.get("/:slug/:a/:b", read);

export default app;
