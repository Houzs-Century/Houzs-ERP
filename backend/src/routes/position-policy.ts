import { Hono, type Context } from "hono";
import type { Env } from "../types";
import { requirePermission } from "../middleware/auth";
import { audit } from "../services/audit";
import { loadTitleState, reachOf, titleEditRefusal } from "./lib/grant-reach";
import { defaultPolicyRow, effectivePolicyRow } from "../services/positionPolicy";
import { holderDepartmentNames, loadDefaultPolicyRow, samePolicy, writePolicyRow } from "../services/positionPolicyDefaults";
import {
  POSITION_COHORTS,
  POSITION_DUTIES,
  RESTRICTED_PROFILES,
  SALES_PROFILES,
  loadAllPositionPolicyRows,
  loadPositionPolicyRow,
  validatePolicyRow,
  type PositionPolicyRow,
} from "../services/positionPolicyRows";

/* Roles & Permissions › Titles (owner 2026-09-16, part B of the review): the
 * per-Title policy row — cohort, profile, money / config / fleet — that
 * services/positionPolicy.ts resolves from before its name-keyed fallback.
 * Reads ride users.read like the sibling matrix; writes need roles.manage and
 * are audited. The whitelists a profile names stay code. */

const app = new Hono<{ Bindings: Env }>();

type PositionRow = { id: number; name: string; slug: string; department_name: string | null; active: number };

type EffectivePolicy = {
  cohort: "god" | "full" | "restricted" | "sales";
  profile: string | null;
  can_move_money: boolean;
  can_write_config: boolean;
  is_fleet: boolean;
  duty: string;
};

/** "row" when the Title's stored row differs from its default (what its name and departments give); "name" when it
 *  is the default, so the screen keeps showing Default and hides Reset. A Title with no row runs fail-closed. */
export function effectiveFor(p: PositionRow, row: PositionPolicyRow | null, fallback: PositionPolicyRow): { source: "row" | "name"; effective: EffectivePolicy } {
  const used = effectivePolicyRow(p.id, row) ?? fallback;
  return {
    source: row && !samePolicy(row, fallback) ? "row" : "name",
    effective: {
      cohort: used.cohort,
      profile: used.profile,
      can_move_money: used.can_move_money,
      can_write_config: used.can_write_config,
      is_fleet: used.is_fleet,
      duty: used.duty,
    },
  };
}

async function policyEditRefusal(c: Context<{ Bindings: Env }>, positionId: number, row: PositionPolicyRow | null): Promise<Response | null> {
  const before = await loadTitleState(c.env, positionId);
  if (!before) return c.json({ error: "Position not found." }, 404);
  const refused = titleEditRefusal(reachOf(c), positionId, before, { ...before, row });
  return refused ? c.json(refused.body, refused.status) : null;
}

async function loadPosition(env: Env, id: number): Promise<PositionRow | null> {
  return env.DB.prepare(
    `SELECT p.id, p.name, p.slug, p.active, d.name AS department_name
       FROM positions p LEFT JOIN departments d ON d.id = p.department_id
      WHERE p.id = ?`,
  )
    .bind(id)
    .first<PositionRow>();
}

app.get("/", requirePermission("users.read"), async (c) => {
  const [positions, rows, holders] = await Promise.all([
    c.env.DB.prepare(
      `SELECT p.id, p.name, p.slug, p.active, d.name AS department_name
         FROM positions p LEFT JOIN departments d ON d.id = p.department_id
        ORDER BY p.id`,
    ).all<PositionRow>(),
    loadAllPositionPolicyRows(c.env),
    holderDepartmentNames(c.env),
  ]);
  return c.json({
    cohorts: POSITION_COHORTS,
    restricted_profiles: RESTRICTED_PROFILES,
    sales_profiles: SALES_PROFILES,
    duties: POSITION_DUTIES,
    positions: (positions.results ?? []).map((p) => {
      const row = rows.get(p.id) ?? null;
      const fallback = defaultPolicyRow(p.id, p.name, [p.department_name, ...(holders.get(p.id) ?? [])]);
      return { id: p.id, name: p.name, slug: p.slug, department_name: p.department_name, active: !!p.active, row, ...effectiveFor(p, row, fallback) };
    }),
  });
});

app.put("/:positionId", requirePermission("roles.manage"), async (c) => {
  const positionId = parseInt(c.req.param("positionId"), 10);
  if (!Number.isFinite(positionId) || positionId <= 0)
    return c.json({ error: "Invalid position id." }, 400);

  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body." }, 400);
  }
  const v = validatePolicyRow(positionId, body);
  if (!v.ok) return c.json({ error: v.error }, 400);

  const position = await loadPosition(c.env, positionId);
  if (!position) return c.json({ error: "Position not found." }, 404);

  const before = await loadPositionPolicyRow(c.env, positionId);
  const row = v.row;
  const gate = await policyEditRefusal(c, positionId, row);
  if (gate) return gate;
  await writePolicyRow(c.env, row, c.get("user").id);

  await audit(c, {
    action: "position_policy.update",
    entityType: "position",
    entityId: positionId,
    summary: `Set policy of Title "${position.name}" to ${row.cohort}${row.profile ? ` / ${row.profile}` : ""}, duty ${row.duty}`,
    meta: { position: position.name, slug: position.slug, before, after: row },
  });

  const after = await loadPositionPolicyRow(c.env, positionId);
  const fallback = await loadDefaultPolicyRow(c.env, positionId, position.name, position.department_name);
  return c.json({ ok: true, row: after, ...effectiveFor(position, after, fallback) });
});

app.delete("/:positionId", requirePermission("roles.manage"), async (c) => {
  const positionId = parseInt(c.req.param("positionId"), 10);
  if (!Number.isFinite(positionId) || positionId <= 0)
    return c.json({ error: "Invalid position id." }, 400);
  const position = await loadPosition(c.env, positionId);
  if (!position) return c.json({ error: "Position not found." }, 404);
  const before = await loadPositionPolicyRow(c.env, positionId);
  const reset = await loadDefaultPolicyRow(c.env, positionId, position.name, position.department_name);
  if (before && samePolicy(before, reset)) return c.json({ ok: true, row: before, ...effectiveFor(position, before, reset) });
  const gate = await policyEditRefusal(c, positionId, reset);
  if (gate) return gate;
  await writePolicyRow(c.env, reset, c.get("user").id);
  await audit(c, {
    action: "position_policy.reset",
    entityType: "position",
    entityId: positionId,
    summary: `Reset policy of Title "${position.name}" to the name rule`,
    meta: { position: position.name, slug: position.slug, before, after: reset },
  });
  return c.json({ ok: true, row: reset, ...effectiveFor(position, reset, reset) });
});

export default app;
