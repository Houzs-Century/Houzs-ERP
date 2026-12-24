import type { MiddlewareHandler } from "hono";
import type { Env } from "../../types";
import { hasPermission, parsePermissions } from "../../services/permissions";
import { positionGrantsWildcard } from "../../services/positionPolicy";
import { loadPositionPolicyRow } from "../../services/positionPolicyRows";

type Refusal = { status: 400 | 403 | 503; error: string; code: string };
type Resource = "users" | "roles" | "positions" | "position-policy";
type Body = Record<string, unknown>;

const OWNER_ONLY: Refusal = {
  status: 403,
  error: "Only an Owner or Super Admin can give, change or take away full access.",
  code: "owner_only",
};

const GRANTS_UNREAD: Refusal = {
  status: 503,
  error: "The companies you work in could not be read just now, so nothing was changed. Please try again.",
  code: "companies_unread",
};

const isFull = (permissions: string | null) => parsePermissions(permissions).includes("*");

async function roleIsFull(env: Env, id: number): Promise<boolean> {
  const r = await env.DB.prepare(`SELECT permissions FROM roles WHERE id = ?`).bind(id).first<{ permissions: string | null }>();
  return isFull(r?.permissions ?? null);
}

async function titleIsFull(env: Env, id: number): Promise<boolean> {
  const p = await env.DB.prepare(`SELECT name FROM positions WHERE id = ?`).bind(id).first<{ name: string }>();
  return p !== null && positionGrantsWildcard(p.name, await loadPositionPolicyRow(env, id));
}

type Holder = { role_id: number | null; position_id: number | null };

const placedFull = async (env: Env, h: Holder): Promise<boolean> =>
  (h.role_id !== null && (await roleIsFull(env, Number(h.role_id)))) || (h.position_id !== null && (await titleIsFull(env, Number(h.position_id))));

async function memberIsFull(env: Env, by: { id: number } | { email: string }): Promise<boolean> {
  const q = "id" in by
    ? env.DB.prepare(`SELECT role_id, position_id FROM users WHERE id = ?`).bind(by.id)
    : env.DB.prepare(`SELECT role_id, position_id FROM users WHERE LOWER(TRIM(email)) = ?`).bind(by.email.toLowerCase().trim());
  const { results } = await q.all<Holder>();
  for (const h of results) if (await placedFull(env, h)) return true;
  return false;
}

async function invitationIsFull(env: Env, id: number): Promise<boolean> {
  const i = await env.DB.prepare(`SELECT role_id, position_id, email FROM invitations WHERE id = ?`).bind(id).first<Holder & { email: string }>();
  return i !== null && ((await placedFull(env, i)) || (await memberIsFull(env, { email: i.email })));
}

function wholeId(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function givesFull(env: Env, body: Body): Promise<Refusal | null> {
  for (const [field, full] of [["role_id", roleIsFull], ["position_id", titleIsFull]] as const) {
    const v = body[field];
    if (v === undefined || v === null || v === "") continue;
    const id = wholeId(v);
    if (id === null) return { status: 400, error: `Invalid ${field}.`, code: "invalid_id" };
    if (await full(env, id)) return OWNER_ONLY;
  }
  return null;
}

async function refusalFor(env: Env, resource: Resource, rest: string[], body: Body): Promise<Refusal | null> {
  const [first = "", second = ""] = rest;
  const invitation = first === "invitations";
  const id = parseInt(invitation ? second : first, 10);
  const known = Number.isInteger(id);
  if (resource === "users") {
    if (known && (await (invitation ? invitationIsFull(env, id) : memberIsFull(env, { id })))) return OWNER_ONLY;
    if (first === "invite" && typeof body.email === "string" && (await memberIsFull(env, { email: body.email }))) return OWNER_ONLY;
    return givesFull(env, body);
  }
  if (resource === "roles") {
    if (Array.isArray(body.permissions) && body.permissions.includes("*")) return OWNER_ONLY;
    return known && (await roleIsFull(env, id)) ? OWNER_ONLY : null;
  }
  if (known && (await titleIsFull(env, id))) return OWNER_ONLY;
  if (resource === "position-policy") {
    if (body.cohort === "god") return OWNER_ONLY;
    if (!known || Object.keys(body).length > 0) return null;
    const p = await env.DB.prepare(`SELECT name FROM positions WHERE id = ?`).bind(id).first<{ name: string }>();
    return positionGrantsWildcard(p?.name ?? null, null) ? OWNER_ONLY : null;
  }
  return typeof body.name === "string" && positionGrantsWildcard(body.name, null) ? OWNER_ONLY : null;
}

/** Full access (`*`) is given, changed or taken away only by someone who holds it:
 *  on a member, an invitation, a role, a Title, and a Title's policy. */
export function ownerTierGate(resource: Resource): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    if (hasPermission(c.get("user").permissions_set, "*")) return next();
    const segments = c.req.path.split("/").map((s) => decodeURIComponent(s));
    const rest = segments.slice(segments.indexOf(resource) + 1);
    if (rest[0] === "me") return next();
    const reads = rest[1] !== "profile-pic" && c.req.method !== "DELETE";
    const text = reads ? await c.req.text() : "";
    let body: unknown = null;
    try {
      if (text !== "") body = JSON.parse(text);
    } catch {
      return c.json({ error: "The request could not be read.", code: "invalid_json" }, 400);
    }
    const setsCompanies = resource === "users" && (rest[0] === "invite" || rest[1] === "companies" || (body !== null && typeof body === "object" && "company_ids" in body));
    if (setsCompanies && c.get("companyGrantsUnread") === true) return c.json({ error: GRANTS_UNREAD.error, code: GRANTS_UNREAD.code }, GRANTS_UNREAD.status);
    const refusal = await refusalFor(c.env, resource, rest, body !== null && typeof body === "object" ? (body as Body) : {});
    if (refusal) return c.json({ error: refusal.error, code: refusal.code }, refusal.status);
    return next();
  };
}
