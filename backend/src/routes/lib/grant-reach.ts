import type { Context } from "hono";
import type { Env } from "../../types";
import type { AuthUser } from "../../services/auth";
import { hasPermission, parsePermissions } from "../../services/permissions";
import { levelRank, resolvePositionAccessFromRows, type AccessLevel } from "../../services/pageAccess";
import { positionGrantsWildcard, resolvePositionPolicy, type PositionAccessFlags } from "../../services/positionPolicy";
import { loadPositionPolicyRow, type PositionPolicyRow } from "../../services/positionPolicyRows";

/**
 * Security audit ERP-02/03 (2026-12-15, review M2/M3): ONE "not beyond the
 * actor" comparison for everything that hands out power — a Role (keys and
 * page levels), a Title (its `*`, page levels, Actions-matrix capabilities and
 * policy: cohort / profile / duty / money / config / fleet). Used by roles,
 * positions, position-policy, position-capabilities and user invite / edit.
 * A `*` holder passes; anyone else may hand out only what they hold.
 */
export type Grant = {
  perms: string[];
  owner: boolean;
  pageAccess: Record<string, AccessLevel> | null;
  capabilities: string[];
  flags: PositionAccessFlags | null;
  duty: string | null;
  fleet: boolean | null;
};

export type ActorReach = {
  star: boolean;
  owner: boolean;
  perms: string[];
  pageAccess: Record<string, AccessLevel>;
  capabilities: string[];
  flags: PositionAccessFlags | null;
  duty: string | null;
  fleet: boolean;
  roleId: number | null;
  positionId: number | null;
};

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const POWER_DUTIES: ReadonlySet<string> = new Set(["management", "finance", "purchasing", "logistic"]);

type ReachUser = Pick<AuthUser, "permissions" | "permissions_set" | "role_name" | "position_name" | "page_access"> &
  Partial<Pick<AuthUser, "role_id" | "position_id" | "position_policy" | "position_capabilities" | "department_name">>;

export function actorReach(user: ReachUser): ActorReach {
  const perms = [...(user.permissions_set ?? new Set(user.permissions ?? []))];
  const star = perms.includes("*");
  const policyRow = user.position_policy ?? null;
  const flags = user.position_id != null
    ? resolvePositionPolicy({ position_name: user.position_name ?? null, department_name: user.department_name ?? null }, policyRow).flags
    : null;
  return {
    star,
    owner: user.role_name === "Owner" || norm(user.position_name) === "owner",
    perms,
    pageAccess: user.page_access ?? {},
    capabilities: user.position_capabilities ?? [],
    flags,
    duty: policyRow?.duty ?? null,
    fleet: policyRow?.is_fleet ?? false,
    roleId: user.role_id ?? null,
    positionId: user.position_id ?? null,
  };
}

const FLAG_POWER: ReadonlyArray<[keyof PositionAccessFlags, (v: unknown) => boolean]> = [
  ["orderScope", (v) => v === "all"],
  ["announcementScope", (v) => v === "all"],
  ["canSeeMargin", (v) => v === true],
  ["canSeeCommission", (v) => v === true],
  ["canMoveMoney", (v) => v === true],
  ["canWriteConfig", (v) => v === true],
];

/** What `granted` holds beyond the actor, in words; empty when it is within reach. */
export function beyondActor(actor: ActorReach, granted: Grant): string[] {
  const out: string[] = [];
  if (granted.owner && !actor.owner) out.push("the Owner");
  if (actor.star) return out;
  for (const p of granted.perms) if (!hasPermission(actor.perms, p)) out.push(p);
  for (const [page, level] of Object.entries(granted.pageAccess ?? {})) {
    if (levelRank(level) > levelRank(actor.pageAccess[page] ?? "none")) out.push(`${page}:${level}`);
  }
  for (const cap of granted.capabilities) if (!actor.capabilities.includes(cap)) out.push(cap);
  if (granted.flags) {
    for (const [key, isPower] of FLAG_POWER) {
      if (isPower(granted.flags[key]) && !(actor.flags && isPower(actor.flags[key]))) out.push(key);
    }
  }
  if (granted.duty && POWER_DUTIES.has(granted.duty) && granted.duty !== actor.duty && actor.duty !== "management") {
    out.push(`duty:${granted.duty}`);
  }
  if (granted.fleet === false && actor.fleet) out.push("fleet-wide delivery board");
  return out;
}

export type ReachRefusal = { status: 403; body: { error: string; code: string; message: string } };

export function reachRefusal(actor: ActorReach, granted: Grant): ReachRefusal | null {
  const missing = beyondActor(actor, granted);
  if (missing.length === 0) return null;
  return {
    status: 403,
    body: {
      error: "grant_exceeds_yours",
      code: "grant_exceeds_yours",
      message: `You can only give access you hold yourself. Missing: ${missing.slice(0, 6).join(", ")}.`,
    },
  };
}

/** A non-`*` actor may not edit the Role or Title they hold themselves. */
export function ownGrantRefusal(actor: ActorReach, held: { roleId?: number | null; positionId?: number | null }): ReachRefusal | null {
  if (actor.star) return null;
  const own = (held.roleId != null && held.roleId === actor.roleId) || (held.positionId != null && held.positionId === actor.positionId);
  if (!own) return null;
  return {
    status: 403,
    body: { error: "own_grant", code: "own_grant", message: "You cannot change the Role or Title you hold yourself. Ask a full administrator." },
  };
}

export const emptyGrant = (): Grant => ({ perms: [], owner: false, pageAccess: null, capabilities: [], flags: null, duty: null, fleet: null });

export function roleGrantFrom(name: string | null, permissions: string[], pageRows: ReadonlyArray<{ page_key: string; level: string }>): Grant {
  return {
    ...emptyGrant(),
    perms: permissions,
    owner: name === "Owner",
    pageAccess: pageRows.length ? explicitLevels(pageRows) : null,
  };
}

function explicitLevels(rows: ReadonlyArray<{ page_key: string; level: string }>): Record<string, AccessLevel> {
  const resolved = resolvePositionAccessFromRows(rows);
  const out: Record<string, AccessLevel> = {};
  for (const [k, v] of Object.entries(resolved)) if (v !== "none") out[k] = v;
  return out;
}

export type TitleState = { name: string | null; departmentName: string | null; row: PositionPolicyRow | null; capabilities: string[] };

export function titleGrantFrom(t: TitleState): Grant {
  if (positionGrantsWildcard(t.name, t.row)) {
    return { ...emptyGrant(), perms: ["*"], owner: norm(t.name) === "owner", capabilities: t.capabilities };
  }
  const policy = resolvePositionPolicy({ position_name: t.name, department_name: t.departmentName }, t.row);
  const pageAccess: Record<string, AccessLevel> = {};
  for (const [k, v] of Object.entries(policy.pageAccess)) if (v !== "none") pageAccess[k] = v;
  return {
    perms: [],
    owner: norm(t.name) === "owner",
    pageAccess,
    capabilities: t.capabilities,
    flags: policy.flags,
    duty: t.row?.duty ?? null,
    fleet: t.row ? t.row.is_fleet : null,
  };
}

export async function loadRoleGrant(env: Env, roleId: number): Promise<Grant | null> {
  const role = await env.DB.prepare(`SELECT name, permissions FROM roles WHERE id = ?`)
    .bind(roleId)
    .first<{ name: string | null; permissions: string | null }>();
  if (!role) return null;
  const rows = await env.DB.prepare(`SELECT page_key, level FROM role_page_access WHERE role_id = ?`)
    .bind(roleId)
    .all<{ page_key: string; level: string }>();
  return roleGrantFrom(role.name, parsePermissions(role.permissions), rows.results ?? []);
}

export async function loadTitleState(env: Env, positionId: number): Promise<TitleState | null> {
  const p = await env.DB.prepare(
    `SELECT p.name, d.name AS department_name
       FROM positions p LEFT JOIN departments d ON d.id = p.department_id
      WHERE p.id = ?`,
  )
    .bind(positionId)
    .first<{ name: string | null; department_name: string | null }>();
  if (!p) return null;
  const policy = await loadPositionPolicyRow(env, positionId);
  const caps = await env.DB.prepare(`SELECT capability FROM position_capabilities WHERE position_id = ?`)
    .bind(positionId)
    .all<{ capability: string }>();
  return {
    name: p.name,
    departmentName: p.department_name,
    row: policy,
    capabilities: (caps.results ?? []).map((r) => r.capability),
  };
}

/** Refusal when the caller may not edit this Title from `before` to `after`. */
export function titleEditRefusal(actor: ActorReach, positionId: number, before: TitleState, after: TitleState): ReachRefusal | null {
  return ownGrantRefusal(actor, { positionId })
    ?? reachRefusal(actor, titleGrantFrom(before))
    ?? reachRefusal(actor, titleGrantFrom(after));
}

export const reachOf = (c: Context<{ Bindings: Env }>) => actorReach(c.get("user"));
