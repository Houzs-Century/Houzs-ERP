import { Hono, type Context } from "hono";
import type { Env } from "../types";
import { requirePermission } from "../middleware/auth";
import { audit } from "../services/audit";
import { MCP_SESSION_ORIGIN } from "../services/audit-session";
import { targetWithinActorCompanies } from "./lib/actor-company-gate";
import { NOT_A_GRANTER, mayGiveFullAccess } from "./lib/full-access-granter";
import { memberIsFull } from "./lib/owner-tier-gate";

type Row = { id: number; email: string; status: string; can_grant_full_access: number };

const app = new Hono<{ Bindings: Env }>();

async function readMember(c: Context<{ Bindings: Env }>): Promise<Row | null> {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return null;
  return c.env.DB.prepare(`SELECT id, email, status, can_grant_full_access FROM users WHERE id = ?`).bind(id).first<Row>();
}

app.get("/:id/full-access-granter", requirePermission("users.manage"), async (c) => {
  const row = await readMember(c);
  if (!row) return c.json({ error: "Member not found." }, 404);
  return c.json({
    ticked: Number(row.can_grant_full_access) === 1,
    hasFullAccess: row.status === "active" && (await memberIsFull(c.env, { id: row.id })),
    canChange: Number(row.id) !== c.get("user").id && (await mayGiveFullAccess(c)),
  });
});

app.put("/:id/full-access-granter", requirePermission("users.manage"), async (c) => {
  if (c.get("sessionOrigin") === MCP_SESSION_ORIGIN) return c.json({ error: "This tick is set in the ERP, never through the AI." }, 403);
  let body: { ticked?: unknown } | null;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const ticked = body?.ticked;
  if (typeof ticked !== "boolean") return c.json({ error: "Send ticked as true or false." }, 400);
  if (!(await mayGiveFullAccess(c))) return c.json(NOT_A_GRANTER, 403);
  const row = await readMember(c);
  if (!row) return c.json({ error: "Member not found." }, 404);
  if (Number(row.id) === c.get("user").id) {
    return c.json({ error: "You cannot change your own tick. Another person who may give full access can, so there is always one left." }, 409);
  }
  const gate = await targetWithinActorCompanies(c, row.id);
  if (!gate.ok) return c.json(gate.body, 403);
  if (ticked && !(row.status === "active" && (await memberIsFull(c.env, { id: row.id })))) {
    return c.json({ error: "Only an active member who already has full access can be ticked." }, 409);
  }
  if (ticked === (Number(row.can_grant_full_access) === 1)) return c.json({ ok: true, ticked });
  await c.env.DB.prepare(`UPDATE users SET can_grant_full_access = ? WHERE id = ?`).bind(ticked ? 1 : 0, row.id).run();
  await audit(c, {
    action: ticked ? "user.full_access_granter.tick" : "user.full_access_granter.untick",
    entityType: "user",
    entityId: row.email,
    summary: ticked ? `${row.email} may now give full access` : `${row.email} may no longer give full access`,
    meta: { target_user_id: row.id, before: !ticked, after: ticked },
  });
  return c.json({ ok: true, ticked });
});

export default app;
