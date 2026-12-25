import { deliverableNow, isVoided, type AnnouncementRow } from "../lib/announcementAudience";
import type { AuthUser } from "./auth";
import type { DocRead } from "./mcp-get-document";
import type { CatalogRoute } from "./mcp-route-catalog";
import { meetsLevel, pageAccessFromPermissions, type AccessLevel } from "./pageAccess";
import { resolveMemberPageAccess } from "./memberPageAccess";
import { positionGrantsWildcard } from "./positionPolicy";
import { policyRowFromDb } from "./positionPolicyRows";
import { applySalesJdOverride } from "./salesJdAccess";
import { hasPermission } from "./permissions";
import { reviewFabricTier, reviewLateDay } from "./mcp-route-reviews-hr-price";
import { block } from "./mcp-safe-text";
import { inLine as show, show as showJson } from "./mcp-shown";
import { normalizePosSettingsGroup, POS_SETTINGS_GROUPS, type PosSettingsGroup } from "../scm/shared/pos-settings";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const sameId = (a: unknown, b: unknown): boolean => (typeof a === "string" || typeof a === "number") && String(a) === String(b);

export type ReviewDeps = { user: AuthUser; read(path: string, company: string | null): Promise<DocRead> };

/** What a reviewed route shows the person, and the pin a confirm compares: any change to it since the proposal refuses the run. */
export type ReviewPair = { field: string; before: string; after: string };
export type ReviewResult = { ok: true; lines: string[]; pin: string; pairs?: ReviewPair[]; alsoHolds?: string } | { ok: false; why: string };

type Powers = { id: number; name: string; permissions: string[]; scopeToPic: boolean; levels: Record<string, string>; rows?: Record<string, string> };

const refuse = (why: string): ReviewResult => ({ ok: false, why });

const sorted = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Obj)[k])]));
  return v;
};
const pinOf = (v: unknown): string => JSON.stringify(sorted(v) ?? null);

async function readAs(deps: ReviewDeps, path: string, company: string | null, what: string): Promise<{ ok: true; value: unknown } | { ok: false; why: string }> {
  const r = await deps.read(path, company);
  return r.ok ? { ok: true, value: r.value } : { ok: false, why: `${what} could not be read as you (HTTP ${r.status})` };
}

const holdsAll = (user: AuthUser): boolean => hasPermission(user.permissions_set, "*");

async function rolePowers(deps: ReviewDeps, roleId: unknown, company: string | null): Promise<{ ok: true; powers: Powers } | { ok: false; why: string }> {
  const roles = await readAs(deps, "/api/roles", company, "the roles");
  if (!roles.ok) return roles;
  const role = list(obj(roles.value).roles).map(obj).find((r) => sameId(r.id, roleId));
  if (!role) return { ok: false, why: `role ${show(roleId)} was not found` };
  const pages = await readAs(deps, "/api/roles/page-access", company, "the roles' page access");
  if (!pages.ok) return pages;
  const row = list(obj(pages.value).roles).map(obj).find((r) => sameId(r.role_id, roleId));
  const permissions = list(role.permissions).filter((p): p is string => typeof p === "string");
  const rows = Object.entries(obj(row?.levels)).filter((e): e is [string, string] => typeof e[1] === "string");
  const levels = rows.length || permissions.includes("*") ? Object.fromEntries(rows) : (pageAccessFromPermissions(new Set(permissions)) as Record<string, string>);
  return { ok: true, powers: { id: Number(role.id), name: String(role.name ?? ""), permissions, scopeToPic: role.scope_to_pic === true, levels, rows: Object.fromEntries(rows) } };
}

/** The part of a role's access the approving person does not hold themselves (owner 2026-12-15: no grant beyond the approver's own). */
export function beyondApprover(user: AuthUser, p: Pick<Powers, "permissions" | "scopeToPic" | "levels">): string[] {
  if (holdsAll(user)) return [];
  const out = p.permissions.filter((x) => !hasPermission(user.permissions_set, x)).map((x) => `permission ${x}`);
  for (const [page, level] of Object.entries(p.levels)) {
    if (!meetsLevel(user.page_access[page] ?? "none", level as AccessLevel)) out.push(`page ${page} at ${level}`);
  }
  if (!p.scopeToPic && user.scope_to_pic) out.push("seeing every person's records (you see only your own)");
  return out;
}

type PositionPowers = { id: number; name: string; god: boolean; capabilities: string[]; levels: Record<string, string>; moneyMove: boolean; configWrite: boolean };

async function positionPowers(deps: ReviewDeps, positionId: unknown, company: string | null): Promise<{ ok: true; powers: PositionPowers } | { ok: false; why: string }> {
  const caps = await readAs(deps, "/api/position-capabilities", company, "the position capabilities");
  if (!caps.ok) return caps;
  const pol = await readAs(deps, "/api/position-policy", company, "the position policy");
  if (!pol.ok) return pol;
  const pos = list(obj(pol.value).positions).map(obj).find((r) => sameId(r.id, positionId));
  if (!pos) return { ok: false, why: `position ${show(positionId)} was not found` };
  const pages = await readAs(deps, `/api/positions/${encodeURIComponent(String(positionId))}/page-access`, company, "the position's page access");
  if (!pages.ok) return pages;
  const eff = obj(pos.effective);
  const levels = Object.fromEntries(
    Object.entries(obj(obj(pages.value).page_access))
      .map(([k, v]): [string, unknown] => [k, obj(v).level])
      .filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== "none"),
  );
  return {
    ok: true,
    powers: {
      id: Number(pos.id),
      name: String(pos.name ?? ""),
      god: obj(obj(caps.value).god)[String(positionId)] === true || eff.cohort === "god",
      capabilities: list(obj(caps.value).grants).map(obj).filter((g) => sameId(g.position_id, positionId)).map((g) => String(g.capability)),
      levels,
      moneyMove: eff.can_move_money === true,
      configWrite: eff.can_write_config === true,
    },
  };
}

/** The part of a position's reach the approving person does not hold: a god position, capabilities, page access and the money / config flags (review of #6543, 2026-12-15). */
export function positionBeyondApprover(user: AuthUser, p: PositionPowers): string[] {
  if (holdsAll(user)) return [];
  if (p.god) return [`position ${p.name} (full super admin)`];
  const own = new Set(user.position_capabilities ?? []);
  const out = p.capabilities.filter((x) => !own.has(x)).map((x) => `capability ${x}`);
  for (const [page, level] of Object.entries(p.levels)) {
    if (!meetsLevel(user.page_access[page] ?? "none", level as AccessLevel)) out.push(`page ${page} at ${level}`);
  }
  if (p.moneyMove && user.position_policy?.can_move_money !== true) out.push("moving money");
  if (p.configWrite && user.position_policy?.can_write_config !== true) out.push("writing configuration");
  return out;
}

type Placement = { positionId: unknown; departmentId?: unknown; departmentName?: unknown };

/** The page access a member would get at sign-in from this role, position and department, worked out with the same functions sign-in uses (memberPageAccess + the Sales JD override), and the part of it the approver does not hold (re-review of #6543, 2026-12-15). */
async function effectiveBeyondApprover(deps: ReviewDeps, role: Powers, at: Placement, company: string | null): Promise<{ ok: true; extra: string[]; departmentName: string | null } | { ok: false; why: string }> {
  let positionName: string | null = null;
  let policyRow = null;
  let departmentName: string | null = typeof at.departmentName === "string" ? at.departmentName : null;
  const hasPosition = at.positionId !== undefined && at.positionId !== null;
  if (hasPosition) {
    const pol = await readAs(deps, "/api/position-policy", company, "the position policy");
    if (!pol.ok) return pol;
    const pos = list(obj(pol.value).positions).map(obj).find((r) => sameId(r.id, at.positionId));
    if (!pos) return { ok: false, why: `position ${show(at.positionId)} was not found` };
    positionName = typeof pos.name === "string" ? pos.name : null;
    policyRow = policyRowFromDb(pos.row ? { ...obj(pos.row), position_id: obj(pos.row).position_id ?? pos.id } : null);
    if (departmentName === null && (at.departmentId === undefined || at.departmentId === null) && typeof pos.department_name === "string") departmentName = pos.department_name;
  }
  if (at.departmentId !== undefined && at.departmentId !== null && departmentName === null) {
    const deps2 = await readAs(deps, "/api/departments", company, "the departments");
    if (!deps2.ok) return deps2;
    const d = list(obj(deps2.value).departments).map(obj).find((r) => sameId(r.id, at.departmentId));
    if (!d) return { ok: false, why: `department ${show(at.departmentId)} was not found` };
    departmentName = String(d.name ?? "");
  }
  const perms = new Set(role.permissions);
  if (perms.has("*") || positionGrantsWildcard(positionName, policyRow)) perms.add("*");
  const resolved = resolveMemberPageAccess({
    permissionsSet: perms,
    positionId: hasPosition ? Number(at.positionId) : null,
    positionName,
    departmentName,
    positionPolicy: policyRow,
    roleRows: Object.entries(role.rows ?? {}).map(([page_key, level]) => ({ page_key, level })),
  }).pageAccess;
  const access = applySalesJdOverride(resolved, { permissions: perms, position_name: positionName, department_name: departmentName, position_policy: policyRow });
  if (holdsAll(deps.user)) return { ok: true, extra: [], departmentName };
  if (perms.has("*")) return { ok: true, extra: ["full super admin"], departmentName };
  const extra = Object.entries(access)
    .filter(([page, level]) => !meetsLevel(deps.user.page_access[page] ?? "none", level))
    .map(([page, level]) => `page ${page} at ${level}`);
  return { ok: true, extra, departmentName };
}

const grantRefusal = (whose: string, extra: string[]): ReviewResult =>
  refuse(`${whose} gives access you do not hold yourself (${extra.slice(0, 8).join(", ")}${extra.length > 8 ? `, and ${extra.length - 8} more` : ""}), and through the AI you may only grant what you hold`);

const diff = (was: readonly string[], now: readonly string[]): { added: string[]; removed: string[] } => ({
  added: now.filter((x) => !was.includes(x)),
  removed: was.filter((x) => !now.includes(x)),
});

const listLine = (label: string, xs: readonly unknown[]): string => shownLine(label, xs.map(show));
const shownLine = (label: string, texts: readonly string[]): string => `${label}: ${texts.length ? texts.join(", ") : "none"}`;

function lineOfAmendment(l: Obj): string {
  const type = String(l.change_type ?? "").toUpperCase();
  const was = obj(l.old_snapshot);
  const ref = l.sales_order_item_id ?? l.purchase_order_item_id;
  const code = l.new_item_code ?? was.itemCode ?? was.item_code;
  const news = Object.entries(l)
    .filter(([k, v]) => k.startsWith("new_") && v !== null && v !== undefined)
    .map(([k, v]) => `${k.slice(4)}: ${show(v)}`);
  const head = type === "ADD" ? "Adds" : type === "REMOVE" ? "Removes" : `Changes (${show(type)})`;
  return `- ${head} line ${show(code ?? "(no code)")}${ref ? ` [${show(ref)}]` : ""}${news.length && type !== "REMOVE" ? `: ${news.join("; ")}` : ""}${Object.keys(was).length ? `; was ${show(was)}` : ""}`;
}

function reviewAmendment(before: unknown, applies: boolean): ReviewResult {
  const doc = obj(before);
  const a = obj(doc.amendment);
  if (!Object.keys(a).length || !Array.isArray(doc.lines)) return refuse("the amendment and its lines could not be read");
  const lines = list(doc.lines).map(obj).sort((x, y) => String(x.id).localeCompare(String(y.id)));
  const removals = lines.filter((l) => String(l.change_type ?? "").trim().toUpperCase() === "REMOVE" || (l.new_qty !== null && l.new_qty !== undefined && Number(l.new_qty) <= 0));
  if (applies && removals.length) return refuse(`this amendment contains line removals (${removals.length} line${removals.length === 1 ? "" : "s"}), which delete order lines: approve it in the ERP`);
  const header = Object.entries(obj(a.header_changes)).map(([k, v]) => `- Header ${k}: ${show(obj(a.old_header_snapshot)[k])} -> ${show(v)}`);
  const out = [
    `Amendment ${show(a.amendment_no ?? a.id)} on ${show(a.so_doc_no ?? a.po_number ?? a.po_id)} (status ${show(a.status)}), reason: ${show(a.reason)}`,
    `${applies ? "Applies every change below to the order as one revision" : "The order stays as it is. None of these asked changes is made"} (${lines.length} line${lines.length === 1 ? "" : "s"}${header.length ? `, ${header.length} header field${header.length === 1 ? "" : "s"}` : ""}):`,
    ...header,
    ...lines.map(lineOfAmendment),
  ];
  return { ok: true, lines: out, pin: pinOf({ amendment: a, lines }) };
}

const domainOf = (email: unknown): string => String(email ?? "").trim().toLowerCase().split("@")[1] ?? "";

async function reviewInvite(deps: ReviewDeps, body: Obj, company: string | null): Promise<ReviewResult> {
  if (typeof body.email !== "string" || !body.email.trim()) return refuse("an invitation needs the invitee's email");
  if (body.role_id === undefined || body.role_id === null) return refuse("an invitation needs a role_id");
  const email = body.email.trim().toLowerCase();
  const found = await readAs(deps, `/api/users?q=${encodeURIComponent(email)}`, company, "the members");
  if (!found.ok) return refuse(found.why);
  if (list(obj(found.value).users).map(obj).some((u) => String(u.email ?? "").trim().toLowerCase() === email)) {
    return refuse(`${email} already has an account; re-inviting it would rewrite that account, so do it in the ERP`);
  }
  const r = await rolePowers(deps, body.role_id, company);
  if (!r.ok) return refuse(r.why);
  const extra = beyondApprover(deps.user, r.powers);
  if (extra.length) return grantRefusal(`Role ${r.powers.name}`, extra);
  let position: PositionPowers | null = null;
  if (body.position_id !== undefined && body.position_id !== null) {
    const p = await positionPowers(deps, body.position_id, company);
    if (!p.ok) return refuse(p.why);
    position = p.powers;
    const more = positionBeyondApprover(deps.user, position);
    if (more.length) return grantRefusal(`Position ${position.name}`, more);
  }
  const eff = await effectiveBeyondApprover(deps, r.powers, { positionId: body.position_id, departmentId: body.department_id }, company);
  if (!eff.ok) return refuse(eff.why);
  if (eff.extra.length) return grantRefusal(`This role, position and department together`, eff.extra);
  const mine = domainOf(deps.user.email);
  const theirs = domainOf(email);
  return {
    ok: true,
    lines: [
      `Invites ${show(email)}${body.name ? ` (${show(body.name)})` : ""} as role ${show(r.powers.name)} (#${r.powers.id})`,
      ...(mine && theirs && mine !== theirs ? [`Outside the company domain: ${show(theirs)} is not @${mine}.`] : []),
      `Position: ${position ? `${show(position.name)} (#${position.id})${position.capabilities.length ? `, capabilities ${position.capabilities.join(", ")}` : ""}` : "none"}`,
      `Department: ${eff.departmentName ? show(eff.departmentName) : "none"}${body.department_id === undefined || body.department_id === null ? "" : ` (#${show(body.department_id)})`}`,
      `Manager: ${body.manager_id === undefined || body.manager_id === null ? "none" : `#${show(body.manager_id)}`}`,
      listLine(`Role ${r.powers.name} permissions`, r.powers.permissions),
      `The ERP emails the invitee a sign-up link; the AI never sees the link.`,
    ],
    pin: pinOf({ email, role: r.powers, position, department: body.department_id ?? null, departmentName: eff.departmentName, manager: body.manager_id ?? null }),
  };
}

async function reviewResend(deps: ReviewDeps, kind: "invite-resend" | "member-resend", id: string, company: string | null): Promise<ReviewResult> {
  const path = kind === "invite-resend" ? "/api/users/invitations" : "/api/users";
  const doc = await readAs(deps, path, company, kind === "invite-resend" ? "the invitations" : "the members");
  if (!doc.ok) return refuse(doc.why);
  const rows = list(obj(doc.value)[kind === "invite-resend" ? "invitations" : "users"]).map(obj);
  const hit = rows.find((r) => sameId(r.id, id));
  if (!hit) return refuse(kind === "invite-resend" ? `invitation #${id} was not found in your scope` : `member #${id} was not found in your scope`);
  const r = await rolePowers(deps, hit.role_id, company);
  if (!r.ok) return refuse(r.why);
  const extra = beyondApprover(deps.user, r.powers);
  if (extra.length) return grantRefusal(`The invitation's role ${r.powers.name}`, extra);
  return {
    ok: true,
    lines: [`Emails the invitation link again to ${show(hit.email)} (role ${show(r.powers.name)}); the AI never sees the link.`],
    pin: pinOf({ email: hit.email, role: r.powers }),
  };
}

const STATUSES = ["active", "disabled"];

async function reviewRoleStatus(deps: ReviewDeps, id: string, body: Obj, before: unknown, company: string | null): Promise<ReviewResult> {
  const target = list(obj(before).users).map(obj).find((u) => sameId(u.id, id));
  if (!target) return refuse(`member #${id} was not found in your scope`);
  if (sameId(target.id, deps.user.id)) return refuse("you cannot change your own role or status");
  if (body.role_id === undefined && body.status === undefined) return refuse("send role_id or status");
  if (body.status !== undefined && !STATUSES.includes(String(body.status))) return refuse(`status is ${STATUSES.join(" or ")}`);
  const out = [`Member: ${show(target.name)} <${show(target.email)}> (#${show(target.id)})`];
  const was = await rolePowers(deps, target.role_id, company);
  if (!was.ok) return refuse(was.why);
  const reach = beyondApprover(deps.user, was.powers);
  if (reach.length) return grantRefusal(`This member's current role ${was.powers.name}`, reach);
  let position: PositionPowers | null = null;
  if (target.position_id !== undefined && target.position_id !== null) {
    const p = await positionPowers(deps, target.position_id, company);
    if (!p.ok) return refuse(p.why);
    position = p.powers;
    const more = positionBeyondApprover(deps.user, position);
    if (more.length) return grantRefusal(`This member's position ${position.name}`, more);
  }
  let now = was.powers;
  if (body.role_id !== undefined && !sameId(body.role_id, target.role_id)) {
    const r = await rolePowers(deps, body.role_id, company);
    if (!r.ok) return refuse(r.why);
    now = r.powers;
    const p = diff(was.powers.permissions, now.permissions);
    out.push(`Role: ${show(was.powers.name)} (#${was.powers.id}) -> ${show(now.name)} (#${now.id})`, listLine("Permissions added", p.added), listLine("Permissions removed", p.removed));
  }
  const status = body.status === undefined ? String(target.status ?? "") : String(body.status);
  if (body.status !== undefined) out.push(`Status: ${show(target.status)} -> ${show(status)}${status === "disabled" ? " (signs them out everywhere, closes their personal mailbox, and permanently removes their shared-mailbox grants: re-enabling does not restore them)" : ""}`);
  if (body.status_reason !== undefined) out.push(`Status reason: ${show(target.status_reason)} -> ${show(body.status_reason)}`);
  const grants = now !== was.powers || (status === "active" && target.status !== "active");
  const extra = grants ? beyondApprover(deps.user, now) : [];
  if (extra.length) return grantRefusal(`Role ${now.name}`, extra);
  const at: Placement = { positionId: target.position_id, departmentId: target.department_id, departmentName: target.department_name };
  for (const [whose, powers] of [[`This member's current access (role ${was.powers.name})`, was.powers], ...(grants ? [[`Role ${now.name} with this member's position and department`, now]] : [])] as Array<[string, Powers]>) {
    const eff = await effectiveBeyondApprover(deps, powers, at, company);
    if (!eff.ok) return refuse(eff.why);
    if (eff.extra.length) return grantRefusal(whose, eff.extra);
  }
  return { ok: true, lines: out, pin: pinOf({ role_id: target.role_id, status: target.status, email: target.email, position_id: target.position_id ?? null, was: was.powers, now, position }) };
}

const strings = (v: unknown): string[] => list(v).filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
const ids = (v: unknown): number[] => list(v).map(Number).filter((n) => Number.isInteger(n) && n > 0);

async function reviewBrands(deps: ReviewDeps, body: Obj, before: unknown, company: string | null): Promise<ReviewResult> {
  if (!Array.isArray(body.brands)) return refuse("brands is the member's full list of brands");
  const was = strings(obj(before).brands);
  const now = [...new Set(strings(body.brands))];
  const mine = await readAs(deps, `/api/users/${deps.user.id}/brands`, company, "your own brands");
  if (!mine.ok) return refuse(mine.why);
  const own = strings(obj(mine.value).brands);
  const everyBrand = holdsAll(deps.user) || own.length === 0;
  if (!everyBrand) {
    if (now.length === 0 && was.length > 0) return refuse("an empty list gives every brand, which is more than your own brands");
    const extra = now.filter((b) => !own.includes(b));
    if (extra.length) return grantRefusal("This list", extra.map((b) => `brand ${b}`));
  }
  const d = diff(was, now);
  return {
    ok: true,
    lines: [listLine("Brands added", d.added), listLine("Brands removed", d.removed), `After: ${now.length ? now.join(", ") : "no brands (every brand's approvals)"}`],
    pin: pinOf(was),
  };
}

async function reviewCompanies(deps: ReviewDeps, body: Obj, before: unknown, company: string | null): Promise<ReviewResult> {
  if (!Array.isArray(body.companies)) return refuse("companies is the member's full list of company ids");
  const was = ids(obj(before).companies);
  const now = [...new Set(ids(body.companies))];
  const mine = await readAs(deps, `/api/users/${deps.user.id}/companies`, company, "your own companies");
  if (!mine.ok) return refuse(mine.why);
  const own = ids(obj(mine.value).companies);
  const extra = now.filter((x) => !own.includes(x));
  if (extra.length) return grantRefusal("This list", extra.map((x) => `company #${x}`));
  const lost = was.filter((x) => !own.includes(x) && !now.includes(x));
  if (lost.length) return refuse(`the member also holds companies you do not (${lost.map((x) => `#${x}`).join(", ")}), and the ERP would drop them`);
  const d = diff(was.map(String), now.map(String));
  return {
    ok: true,
    lines: [listLine("Companies added (ids)", d.added), listLine("Companies removed (ids)", d.removed), "Sets only which companies the member may open."],
    pin: pinOf(was),
  };
}

async function reviewRole(deps: ReviewDeps, id: string | undefined, body: Obj, before: unknown): Promise<ReviewResult> {
  const role = id === undefined ? null : list(obj(before).roles).map(obj).find((r) => sameId(r.id, id)) ?? null;
  if (id !== undefined && !role) return refuse(`role #${id} was not found`);
  const was = role ? list(role.permissions).filter((p): p is string => typeof p === "string") : [];
  if (role) {
    const reach = beyondApprover(deps.user, { permissions: was, levels: {}, scopeToPic: role.scope_to_pic !== false });
    if (reach.length) return grantRefusal(`Role ${String(role.name ?? "")} already`, reach);
  }
  const now = body.permissions === undefined ? was : strings(body.permissions);
  const scopeToPic = body.scope_to_pic === undefined ? role?.scope_to_pic === true : body.scope_to_pic === true;
  const d = diff(was, now);
  const widensScope = !scopeToPic && (role === null || role.scope_to_pic === true);
  const extra = beyondApprover(deps.user, { permissions: d.added, levels: {}, scopeToPic: !widensScope });
  if (extra.length) return grantRefusal(`Role ${String(body.name ?? role?.name ?? "")}`, extra);
  const out = [
    role ? `Role: ${show(role.name)} (#${show(role.id)}), ${show(role.member_count ?? 0)} member(s) hold it` : `New role: ${show(body.name)}`,
    ...(body.name !== undefined && role ? [`Name: ${show(role.name)} -> ${show(body.name)}`] : []),
    ...(body.description !== undefined ? [`Description: ${show(role?.description)} -> ${show(body.description)}`] : []),
    listLine("Permissions added", d.added),
    listLine("Permissions removed", d.removed),
    ...(body.scope_to_pic !== undefined || !role ? [`Sees only each person's own records: ${scopeToPic ? "yes" : "no"}`] : []),
  ];
  return { ok: true, lines: out, pin: pinOf(role) };
}

async function reviewPageAccess(deps: ReviewDeps, id: string, body: Obj, before: unknown, company: string | null): Promise<ReviewResult> {
  if (!Array.isArray(body.entries) || body.entries.length === 0) return refuse("entries is the role's full page-access list");
  const row = list(obj(before).roles).map(obj).find((r) => sameId(r.role_id, id));
  if (!row) return refuse(`role #${id} was not found`);
  const current = await rolePowers(deps, id, company);
  if (!current.ok) return refuse(current.why);
  const reach = beyondApprover(deps.user, current.powers);
  if (reach.length) return grantRefusal(`Role ${current.powers.name} already`, reach);
  const was = obj(row.levels);
  const now: Record<string, string> = {};
  for (const e of body.entries.map(obj)) {
    if (typeof e.pageKey !== "string" || typeof e.level !== "string") return refuse("each entry is {pageKey, level}");
    now[e.pageKey] = e.level;
  }
  const pages = [...new Set([...Object.keys(was), ...Object.keys(now)])].sort();
  const moved = pages.filter((p) => String(was[p] ?? "none") !== String(now[p] ?? "none"));
  const raised = Object.fromEntries(moved.filter((p) => !meetsLevel(String(was[p] ?? "none") as AccessLevel, String(now[p] ?? "none") as AccessLevel)).map((p) => [p, now[p]]));
  const extra = beyondApprover(deps.user, { permissions: [], levels: raised, scopeToPic: true });
  if (extra.length) return grantRefusal("This page access", extra);
  return {
    ok: true,
    lines: [`Page access of role #${id}: ${moved.length} page(s) change`, ...moved.map((p) => `- ${p}: ${show(was[p] ?? "none")} -> ${show(now[p] ?? "none")}`)],
    pin: pinOf({ hasRows: row.has_rows, levels: was }),
  };
}

const listRow = (route: CatalogRoute, params: Record<string, string>, page: unknown): Obj | undefined => {
  const cfg = route.inList;
  const row = cfg ? list(obj(page)[cfg.key]).map(obj).find((r) => sameId(r[cfg.id ?? "id"], params[cfg.param ?? "id"])) : undefined;
  return row && { ...row, ...Object.fromEntries(Object.entries(cfg?.from ?? {}).map(([sent, held]) => [sent, row[held]])) };
};

/** The record a change is compared with: the row itself where the route replaces one whole row of a list page, else what was read. */
export const recordRead = (route: CatalogRoute, params: Record<string, string>, read: unknown): unknown => (route.inList?.whole ? listRow(route, params, read) ?? read : read);

function reviewInList(route: CatalogRoute, params: Record<string, string>, body: Obj, before: unknown): ReviewResult {
  const cfg = route.inList;
  if (!cfg) return refuse("this route has no reviewed list reader");
  const want = params[cfg.param ?? "id"];
  const row = listRow(route, params, before);
  if (!row) return refuse(`#${want} is not waiting in the list you can see (it may be decided already, or not in your scope)`);
  const texts = cfg.text ?? [];
  const shown = Object.fromEntries([...cfg.show, ...texts].map((k) => [k, row[k]]));
  return {
    ok: true,
    lines: [...(cfg.whole ? [] : [`Record #${show(want)}: ${cfg.show.map((k) => `${k}: ${show(row[k])}`).join("; ")}`, ...texts.flatMap((k) => block(k, typeof row[k] === "string" ? row[k] : ""))]), ...Object.entries(body).map(([k, v]) => `- ${k}: ${cfg.whole ? `${show(row[k])} -> ` : ""}${show(v)}`)],
    pin: pinOf(shown),
  };
}

const itemKey = (x: Obj): string => `${String(x.item_code ?? "").trim()}|${String(x.item_description ?? "").trim()}`;
const payKey = (x: Obj): string => `${String(x.paid_at ?? "").slice(0, 10)}|${String(x.payment_method ?? "").trim()}|${Number(x.amount ?? 0)}`;
const itemText = (x: Obj): string => `${show(x.item_code ?? x.item_description ?? "(no code)")} x${show(x.qty ?? 1)} @ RM ${show(x.unit_price ?? 0)}`;
const payText = (x: Obj): string => `${show(String(x.paid_at ?? "").slice(0, 10))} ${show(x.payment_method)} RM ${show(x.amount)}`;

const QUIET = new Set(["id", "entry_id", "created_at", "updated_at", "sort_order", "position", "line_no"]);

function changedPairs(was: Obj[], now: Obj[], key: (x: Obj) => string, label: (x: Obj) => string): string[] {
  const left = now.slice();
  const out: string[] = [];
  for (const w of was) {
    const i = left.findIndex((n) => key(n) === key(w));
    if (i < 0) continue;
    const n = left.splice(i, 1)[0];
    const fields = [...new Set([...Object.keys(w), ...Object.keys(n)])].filter((k) => !QUIET.has(k) && k in n && JSON.stringify(w[k] ?? null) !== JSON.stringify(n[k] ?? null));
    if (fields.length) out.push(`${label(w)}: ${fields.map((k) => `${k}: ${show(w[k])} -> ${show(n[k])}`).join("; ")}`);
  }
  return out;
}

function unmatched(was: Obj[], now: Obj[], key: (x: Obj) => string): Obj[] {
  const left = now.map(key);
  return was.filter((w) => {
    const i = left.indexOf(key(w));
    if (i < 0) return true;
    left.splice(i, 1);
    return false;
  });
}

async function reviewSalesChange(deps: ReviewDeps, route: CatalogRoute, params: Record<string, string>, before: unknown, company: string | null): Promise<ReviewResult> {
  const want = params.reqId;
  const row = list(obj(before).requests).map(obj).find((r) => sameId(r.id, want));
  if (!row) return refuse(`#${want} is not waiting in the list you can see (it may be decided already, or not in your scope)`);
  let payload: Obj;
  try {
    payload = obj(typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload);
  } catch {
    return refuse("the requested change could not be read");
  }
  const entry = await readAs(deps, `/api/sales/entries/${encodeURIComponent(String(row.entry_id))}`, company, "the sales entry");
  if (!entry.ok) return refuse(entry.why);
  const wasItems = list(obj(entry.value).items).map(obj);
  const wasPays = list(obj(entry.value).payments).map(obj);
  const out = [`Change request #${show(want)} on ${show(row.doc_no)} (${show(row.customer_name)}): ${show(row.summary)}`];
  const fields = Object.entries(payload).filter(([k]) => k !== "items" && k !== "payments");
  const head = obj(obj(entry.value).entry);
  out.push(...fields.map(([k, v]) => `- ${k}: ${show(head[k])} -> ${show(v)}`));
  const removed: string[] = [];
  if (Array.isArray(payload.items)) {
    const now = payload.items.map(obj);
    const gone = unmatched(wasItems, now, itemKey);
    const added = unmatched(now, wasItems, itemKey);
    removed.push(...gone.map((x) => `item ${itemText(x)}`));
    out.push(shownLine("Items added", added.map(itemText)), shownLine("Items removed", gone.map(itemText)), shownLine("Items changed", changedPairs(wasItems, now, itemKey, itemText)), `Items after: ${now.length}`);
  }
  if (Array.isArray(payload.payments)) {
    const now = payload.payments.map(obj);
    const gone = unmatched(wasPays, now, payKey);
    const added = unmatched(now, wasPays, payKey);
    removed.push(...gone.map((x) => `payment ${payText(x)}`));
    out.push(shownLine("Payments added", added.map(payText)), shownLine("Payments removed", gone.map(payText)), shownLine("Payments changed", changedPairs(wasPays, now, payKey, payText)));
  }
  if (removed.length) return refuse(`this change request removes ${removed.slice(0, 6).join(", ")}${removed.length > 6 ? `, and ${removed.length - 6} more` : ""}: approve it in the ERP`);
  return { ok: true, lines: out, pin: pinOf({ route: route.path, row, wasItems, wasPays }) };
}

const keyPaths = (v: unknown, at: string): string[] =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v as Obj).flatMap(([k, x]) => [`${at}${k}`, ...keyPaths(x, `${at}${k}.`)]) : [];

function reviewPosSettings(params: Record<string, string>, body: Obj, before: unknown): ReviewResult {
  const group = String(params.group);
  const was = obj(obj(obj(before).settings)[group]);
  if (!Object.keys(was).length) return refuse(`the POS ${group} settings could not be read to compare`);
  const value = obj(body.value);
  const sent = new Set(keyPaths(value, ""));
  const left = keyPaths(was, "").filter((k) => !sent.has(k));
  if (left.length) return refuse(`the POS ${group} settings are replaced as a whole, so every current field must be sent back, or it resets to its default; missing ${left.join(", ")}`);
  if (!(POS_SETTINGS_GROUPS as readonly string[]).includes(group)) return refuse(`${group} is not a POS settings group`);
  const stored = normalizePosSettingsGroup(group as PosSettingsGroup, value);
  if (pinOf(stored) !== pinOf(value)) return refuse(`the POS ${group} settings would not be stored as sent (a value of the wrong type or shape, or a field the group does not have, falls back to the default); send each field in the type it has now`);
  const shorter = Object.keys(was).filter((k) => Array.isArray(was[k]) && Array.isArray(value[k]) && (value[k] as unknown[]).length < (was[k] as unknown[]).length);
  if (shorter.length) return refuse(`this removes entries from ${shorter.sort().join(", ")}: remove list entries in the ERP`);
  const lines = Object.keys(value).sort().filter((k) => JSON.stringify(value[k]) !== JSON.stringify(was[k])).map((k) => `${k}: ${showJson(JSON.stringify(was[k] ?? null))} -> ${showJson(JSON.stringify(value[k]))}`);
  return { ok: true, lines: [`POS ${group} settings`, ...(lines.length ? lines : ["no field changes"])], pin: pinOf({ group, was }) };
}

const rm = (sen: unknown): string => `RM ${(Number(sen) / 100).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function reviewLorryBack(deps: ReviewDeps, before: unknown, company: string | null): Promise<ReviewResult> {
  const w = obj(before);
  if (typeof w.lorry_id !== "string" || !w.unavailable_from || !w.unavailable_to) return refuse("the lorry's off-road period could not be read");
  const lorry = `/api/fleet-maintenance/vehicles/${encodeURIComponent(w.lorry_id)}`;
  const [v, o] = await Promise.all([readAs(deps, lorry, company, "the lorry"), readAs(deps, `${lorry}/off-road`, company, "the lorry's off-road periods")]);
  if (!v.ok) return v;
  if (!o.ok) return o;
  const plate = obj(obj(v.value).vehicle).plate;
  if (!plate) return refuse("the lorry's plate could not be read");
  const today = String(obj(o.value).today ?? "");
  const all = list(obj(o.value).windows).map(obj);
  const mine = all.find((x) => sameId(x.id, w.id));
  if (!mine || !today) return refuse("this off-road period is not in the lorry's list any more");
  if (mine.source === "dp_job") return refuse("this period belongs to a lorry service job, so it ends when that job does");
  if (mine.source === "repair_days") return refuse("this period was set with Repair Days on the dashboard, so it is changed there");
  const from = String(w.unavailable_from).slice(0, 10);
  const until = String(w.unavailable_to).slice(0, 10);
  if (until < today) return refuse(`this period ended on ${until}: the lorry is already back`);
  const started = from < today;
  const still = all.filter((x) => x !== mine && String(x.from) <= today && (x.to === null || String(x.to) >= today));
  return {
    ok: true,
    lines: [
      `Lorry: ${show(plate)}. Off the road from ${show(from)} ${until >= "9999" ? "with no end date" : `to ${show(until)}`}. Reason: ${show(w.reason)}`,
      started ? "This period ends yesterday, so from today it no longer blocks the lorry." : "This period starts today or later, so it is removed.",
      still.length ? `The lorry STAYS off the road: another period still covers today (${still.map((x) => `${show(x.from)} to ${x.to === null ? "no end date" : show(x.to)}, ${show(x.reason)}`).join("; ")}).` : "No other off-road period covers today.",
    ],
    alsoHolds: `lorry ${w.lorry_id}`,
    pin: pinOf([w.lorry_id, w.unavailable_from, w.unavailable_to, w.reason, started, still.map((x) => x.id)]),
  };
}

async function reviewPosEvent(deps: ReviewDeps, body: Obj, before: unknown, company: string | null): Promise<ReviewResult> {
  const was = obj(before);
  if (!Array.isArray(was.items) || !Array.isArray(was.price_overrides) || !Array.isArray(was.item_ids)) return refuse("the event's POS setup could not be read to compare");
  if (!Object.keys(body).length) return refuse("nothing to change was sent");
  const items = new Map(was.items.map(obj).map((i) => [Number(i.id), i]));
  const nameOf = (id: number): string => `${show(items.get(id)?.item_code)} ${show(items.get(id)?.name)}`;
  const lines = [`Event: ${show(was.event_name)} (${show(was.event_code)})`, "Cashiers and tills on this event do not change."];
  if (Object.keys(body).some((k) => k !== "stock_source_warehouse_id")) lines.push("Tills already prepared get this only after someone presses Push catalog update in the ERP.");
  const pairs: ReviewPair[] = [];
  if (body.catalog_scope !== undefined && body.catalog_scope !== "ALL" && body.catalog_scope !== "PICK") return refuse("catalog_scope takes ALL or PICK");

  if (typeof body.receipt_header === "string" && body.receipt_header.length > 500) return refuse("the receipt header is longer than 500 characters, too long to show in full");

  if (body.price_overrides !== undefined) {
    const now = new Map<number, number>();
    for (const row of list(body.price_overrides).map(obj)) {
      const id = row.pos_item_id;
      if (typeof id !== "number") return refuse(`item ${show(id)} must be sent as the item's number`);
      const sen = row.price_sen;
      if (!items.has(id)) return refuse(`item ${show(row.pos_item_id)} is not a POS item of this company`);
      if (now.has(id)) return refuse(`${nameOf(id)} is in the prices twice`);
      if (typeof sen !== "number" || !Number.isInteger(sen) || sen < 0) return refuse(`the price of ${nameOf(id)} must be a whole number of sen, 0 or more`);
      now.set(id, sen);
    }
    const had = new Map(was.price_overrides.map(obj).map((r) => [Number(r.pos_item_id), Number(r.price_sen)]));
    const usual = (id: number): string => `no event price (sells at ${rm(items.get(id)?.price_sen)})`;
    const moved = [...new Set([...had.keys(), ...now.keys()])].filter((id) => had.get(id) !== now.get(id));
    for (const id of moved) pairs.push({ field: `Event price of ${nameOf(id)}`, before: had.has(id) ? rm(had.get(id)) : usual(id), after: now.has(id) ? rm(now.get(id)) : usual(id) });
    const kept = [...now.keys()].filter((id) => !moved.includes(id)).length;
    if (!moved.length) lines.push("Event prices: no change.");
    else if (kept) lines.push(`Event prices that stay as they are: ${kept}`);
  }

  if (body.item_ids !== undefined) {
    const now = list(body.item_ids).filter((x): x is number => typeof x === "number");
    if (now.length !== list(body.item_ids).length) return refuse("every item of the pick list must be sent as the item's number");
    const twice = now.find((id, i) => now.indexOf(id) !== i);
    if (twice !== undefined) return refuse(`${nameOf(twice)} is on the pick list twice`);
    const stray = now.find((id) => !items.has(id));
    if (stray !== undefined) return refuse(`item ${show(stray)} is not a POS item of this company`);
    const had = was.item_ids.map(Number);
    for (const id of now.filter((x) => !had.includes(x))) pairs.push({ field: `Pick list, ${nameOf(id)}`, before: "not on it", after: "on it" });
    for (const id of had.filter((x) => !now.includes(x))) pairs.push({ field: `Pick list, ${nameOf(id)}`, before: "on it", after: "taken off" });
    lines.push(`Pick list: ${had.length} items -> ${now.length} items`);
  }
  const scope = body.catalog_scope ?? was.catalog_scope;
  const picked = body.item_ids === undefined ? was.item_ids.length : list(body.item_ids).length;
  const touchesList = body.catalog_scope !== undefined || body.item_ids !== undefined;
  if (scope === "PICK" && picked === 0 && !touchesList) lines.push("This event sells only its pick list, and the list is already empty, so it has nothing to sell. This change does not alter that.");
  if (scope === "PICK" && picked === 0 && touchesList) return refuse("this event would sell only the pick list, and the pick list would be empty, so nothing could be sold");

  const onList: unknown[] = body.item_ids === undefined ? was.item_ids : list(body.item_ids);
  if (scope === "PICK" && picked > 0 && onList.every((id) => items.get(Number(id))?.active === false)) lines.push("Every item on the pick list is switched off in the POS, so the event has nothing to sell until one is switched on.");

  if (body.stock_source_warehouse_id !== undefined) {
    lines.push("The new stock source counts from the next sales a till sends in, without Push catalog update. Sales already in the ERP keep the old one; sales still waiting on a till use the new one.");
    const r = await readAs(deps, "/api/scm/inventory/warehouses", company, "the warehouses");
    if (!r.ok) return r;
    const all = list(obj(r.value).warehouses).map(obj);
    const label = (id: unknown): string | null => {
      if (id === null || id === "") return "the POS store in General";
      const w = all.find((x) => sameId(x.id, id));
      return w ? `${show(w.code)} ${show(w.name)}` : null;
    };
    const next = label(body.stock_source_warehouse_id);
    if (!next) return refuse("that stock source is not a warehouse of this company");
    pairs.push({ field: "Stock source", before: label(was.stock_source_warehouse_id) ?? "a warehouse no longer listed", after: next });
  }
  return { ok: true, lines, pairs, pin: pinOf({ prices: was.price_overrides, picks: was.item_ids, scope: was.catalog_scope, stock: was.stock_source_warehouse_id, shown: pairs }) };
}

function reviewNoticeReminder(before: unknown): ReviewResult {
  const notice = obj(before) as Obj & AnnouncementRow;
  if (!notice.id) return refuse("the notice could not be read");
  if (isVoided(notice)) return refuse("this notice is voided, and the ERP does not remind a voided notice");
  const shown = deliverableNow(notice);
  return { ok: true, lines: shown ? [] : ["Staff cannot see this notice now (it is not approved, switched off, not due yet, or ended), so this reminder reaches nobody until it shows."], pin: pinOf(shown) };
}

/** Run a route's reviewed check: at propose for the summary and pin, and again at confirm with the person approving. */
export async function reviewRoute(deps: ReviewDeps, route: CatalogRoute, params: Record<string, string>, body: unknown, before: unknown, company: string | null): Promise<ReviewResult> {
  const b = obj(body);
  switch (route.review) {
    case "amendment":
      return reviewAmendment(before, true);
    case "amendment-reject": {
      const r = reviewAmendment(before, false);
      return r.ok ? { ...r, lines: [...r.lines, ...Object.entries(b).map(([k, v]) => `- ${k}: ${show(v)}`)] } : r;
    }
    case "user-invite":
      return reviewInvite(deps, b, company);
    case "invite-resend":
    case "member-resend":
      return reviewResend(deps, route.review, params.id, company);
    case "user-role-status":
      return reviewRoleStatus(deps, params.id, b, before, company);
    case "user-brands":
      return reviewBrands(deps, b, before, company);
    case "user-companies":
      return reviewCompanies(deps, b, before, company);
    case "role":
      return reviewRole(deps, params.id, b, before);
    case "role-page-access":
      return reviewPageAccess(deps, params.id, b, before, company);
    case "in-list":
      return reviewInList(route, params, b, before);
    case "sales-change":
      return reviewSalesChange(deps, route, params, before, company);
    case "pos-settings":
      return reviewPosSettings(params, b, before);
    case "lorry-back":
      return reviewLorryBack(deps, before, company);
    case "notice-reminder":
      return reviewNoticeReminder(before);
    case "pos-event":
      return reviewPosEvent(deps, b, before, company);
    case "late-day":
      return reviewLateDay(deps, b, company);
    case "fabric-tier":
      return reviewFabricTier(deps, b, company);
    case undefined:
      return { ok: true, lines: [], pin: "" };
  }
}
