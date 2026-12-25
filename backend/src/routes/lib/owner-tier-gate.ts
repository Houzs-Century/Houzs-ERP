import type { Context, MiddlewareHandler } from "hono";
import type { Env } from "../../types";
import { hasPermission, parsePermissions } from "../../services/permissions";
import { positionGrantsWildcard } from "../../services/positionPolicy";
import { loadPositionPolicyRow } from "../../services/positionPolicyRows";
import { NOT_A_GRANTER, mayGiveFullAccess } from "./full-access-granter";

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

/** Is this member on a role or Title with full access? */
export async function memberIsFull(env: Env, by: { id: number } | { email: string }): Promise<boolean> {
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

const sameText = (a: unknown, b: unknown): boolean => String(a ?? "").toLowerCase().trim() === String(b ?? "").toLowerCase().trim();

type Member = Holder & { id: number; email: string; status: string };

const memberById = (env: Env, id: number) =>
  env.DB.prepare(`SELECT id, email, status, role_id, position_id FROM users WHERE id = ?`).bind(id).first<Member>();

/** Would this place a member on a role or Title with full access that they are not already on? */
async function placesOnFull(env: Env, body: Body, now: Holder | null): Promise<Refusal | boolean> {
  for (const [field, full] of [["role_id", roleIsFull], ["position_id", titleIsFull]] as const) {
    const v = body[field];
    if (v === undefined || v === null || v === "") continue;
    const id = wholeId(v);
    if (id === null) return { status: 400, error: `Invalid ${field}.`, code: "invalid_id" };
    if (now !== null && Number(now[field]) === id) continue;
    if (await full(env, id)) return true;
  }
  return false;
}

type Target = { first: string; second: string; invitation: boolean; id: number; known: boolean; removes: boolean };

function targetOf(rest: string[], method: string): Target {
  const [first = "", second = ""] = rest;
  const invitation = first === "invitations";
  const id = parseInt(invitation ? second : first, 10);
  return { first, second, invitation, id, known: Number.isInteger(id), removes: method === "DELETE" };
}

/** Does this act on something that has full access now? */
async function touchesFull(env: Env, resource: Resource, t: Target, body: Body): Promise<boolean> {
  if (resource === "users") {
    if (t.known) return t.invitation ? invitationIsFull(env, t.id) : memberIsFull(env, { id: t.id });
    return t.first === "invite" && typeof body.email === "string" && memberIsFull(env, { email: body.email });
  }
  return t.known && (resource === "roles" ? roleIsFull(env, t.id) : titleIsFull(env, t.id));
}

/** Does this give full access to someone, or to a role or Title, that does not have it now? */
async function givesFull(env: Env, resource: Resource, t: Target, body: Body): Promise<Refusal | boolean> {
  if (resource === "users") {
    if (t.invitation) return t.known && !t.removes && invitationIsFull(env, t.id);
    const now = t.known ? await memberById(env, t.id) : null;
    const comesIn = now !== null && now.status !== "active" && (body.status === "active" || t.second === "resend-invite");
    const readdressed = now !== null && body.email !== undefined && !sameText(body.email, now.email);
    if ((comesIn || readdressed) && (await placedFull(env, now))) return true;
    return placesOnFull(env, body, now);
  }
  if (await touchesFull(env, resource, t, body)) return false;
  if (resource === "roles") return Array.isArray(body.permissions) && body.permissions.includes("*");
  if (resource === "position-policy") {
    if (body.cohort === "god") return true;
    if (!t.known || Object.keys(body).length > 0) return false;
    const p = await env.DB.prepare(`SELECT name FROM positions WHERE id = ?`).bind(t.id).first<{ name: string }>();
    return positionGrantsWildcard(p?.name ?? null, null);
  }
  return typeof body.name === "string" && positionGrantsWildcard(body.name, null);
}

/** Does this take full access off a role or Title that a member who may give it is on? */
async function stripsGranter(env: Env, resource: Exclude<Resource, "users">, t: Target, body: Body): Promise<boolean> {
  if (!t.known) return false;
  const column = resource === "roles" ? "role_id" : "position_id";
  const row = await env.DB.prepare(`SELECT id FROM users WHERE ${column} = ? AND can_grant_full_access = 1`).bind(t.id).first();
  if (row === null || !(await touchesFull(env, resource, t, body))) return false;
  if (t.removes) return true;
  if (resource === "roles") return body.permissions !== undefined && !(Array.isArray(body.permissions) && body.permissions.includes("*"));
  if (resource === "position-policy") return body.cohort !== "god";
  if (body.name === undefined) return false;
  const p = await env.DB.prepare(`SELECT name FROM positions WHERE id = ?`).bind(t.id).first<{ name: string }>();
  return !sameText(body.name, p?.name);
}

/** Does this take over, change the rights of, or remove a member who may give full access? */
async function handlesGranter(env: Env, t: Target, body: Body): Promise<boolean> {
  if (t.invitation) return false;
  if (t.first === "invite") {
    if (typeof body.email !== "string") return false;
    const row = await env.DB.prepare(`SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND can_grant_full_access = 1`)
      .bind(body.email.toLowerCase().trim())
      .first();
    return row !== null;
  }
  if (!t.known || t.second === "profile-pic" || t.second === "brands") return false;
  const row = await env.DB.prepare(`SELECT id, email, status, role_id, position_id FROM users WHERE id = ? AND can_grant_full_access = 1`)
    .bind(t.id)
    .first<Member>();
  if (row === null) return false;
  if (t.removes || t.second !== "") return true;
  if (body.password || body.company_ids !== undefined) return true;
  return (["email", "status", "role_id", "position_id"] as const).some((k) => body[k] !== undefined && !sameText(body[k], row[k]));
}

/** For a door outside these four resources that hands someone a way into `userId`'s account. */
export async function accountDoorRefusal(c: Context<{ Bindings: Env }>, userId: number): Promise<{ error: string; code: string } | null> {
  if (!hasPermission(c.get("user").permissions_set, "*")) return (await memberIsFull(c.env, { id: userId })) ? OWNER_ONLY : null;
  const granter = await c.env.DB.prepare(`SELECT id FROM users WHERE id = ? AND can_grant_full_access = 1`).bind(userId).first();
  return granter !== null && !(await mayGiveFullAccess(c)) ? NOT_A_GRANTER : null;
}

/** Full access (`*`) on a member, an invitation, a role, a Title and a Title's policy: only someone who
 *  holds it changes it or takes it away, and only someone ticked "May give full access" gives it. */
export function ownerTierGate(resource: Resource): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    const holdsFull = hasPermission(c.get("user").permissions_set, "*");
    if (holdsFull && (await mayGiveFullAccess(c))) return next();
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
    if (!holdsFull && setsCompanies && c.get("companyGrantsUnread") === true) return c.json({ error: GRANTS_UNREAD.error, code: GRANTS_UNREAD.code }, GRANTS_UNREAD.status);
    const fields = body !== null && typeof body === "object" ? (body as Body) : {};
    const target = targetOf(rest, c.req.method);
    const gives = await givesFull(c.env, resource, target, fields);
    if (typeof gives === "object") return c.json({ error: gives.error, code: gives.code }, gives.status);
    if (holdsFull) {
      const refused = gives || (await (resource === "users" ? handlesGranter(c.env, target, fields) : stripsGranter(c.env, resource, target, fields)));
      return refused ? c.json(NOT_A_GRANTER, 403) : next();
    }
    if (gives || (await touchesFull(c.env, resource, target, fields))) return c.json({ error: OWNER_ONLY.error, code: OWNER_ONLY.code }, 403);
    return next();
  };
}
