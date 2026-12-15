import type { Context } from "hono";
import type { Env } from "../../types";
import type { AuthUser } from "../../services/auth";
import { hasPermission, parsePermissions } from "../../services/permissions";
import { positionGrantsWildcard } from "../../services/positionPolicy";
import { verifyPassword } from "../../services/auth";
import { acceptTotpCode } from "../../services/totpCheck";
import { clientIp } from "../../middleware/rateLimit";
import { writeAudit } from "../../services/audit";
import { reserveAttempts, settleAttempts, stepUpKey } from "../../services/attemptGuard";
import { targetWithinActorCompanies } from "./actor-company-gate";
import { actorReach, loadRoleGrant, loadTitleState, reachRefusal, titleGrantFrom } from "./grant-reach";

/**
 * Security audit ERP-02/03/04 (2026-12-15). One rule set for every write that
 * hands a member's power or account to someone else:
 *   - nobody grants a permission, role or Title they do not hold themselves;
 *   - only the Owner changes the Owner, only a `*` holder changes a `*` holder,
 *     and a member whose permissions reach past the actor's is out of reach;
 *   - the target must sit inside the actor's companies (targetWithinActorCompanies).
 */
export type Authority = { perms: string[]; owner: boolean };

export type Refusal = { status: 403 | 404 | 422 | 428 | 429 | 503; body: { error: string; message: string; code: string; needs_code?: boolean } };

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/** Owner = the system Owner role, or the Owner Title. */
export function isOwnerAccount(roleName: string | null | undefined, positionName: string | null | undefined): boolean {
  return roleName === "Owner" || norm(positionName) === "owner";
}

/** The permissions a role and Title confer together, as services/auth.ts hydrates them. */
export function effectivePermissions(
  rolePermissionsJson: string | null | undefined,
  positionName: string | null | undefined,
  policyCohort: string | null | undefined,
): string[] {
  const perms = parsePermissions(rolePermissionsJson);
  const god = policyCohort ? policyCohort === "god" : positionGrantsWildcard(positionName ?? null, null);
  if (god && !perms.includes("*")) perms.push("*");
  return perms;
}

export function actorAuthority(user: Pick<AuthUser, "permissions" | "permissions_set" | "role_name" | "position_name">): Authority {
  const set = user.permissions_set ?? new Set(user.permissions ?? []);
  return { perms: [...set], owner: isOwnerAccount(user.role_name, user.position_name) };
}

/** The keys of `wanted` that `actorPerms` does not cover. */
export function uncoveredPermissions(actorPerms: ReadonlyArray<string>, wanted: Iterable<string>): string[] {
  const out: string[] = [];
  for (const p of wanted) if (!hasPermission(actorPerms, p)) out.push(p);
  return out;
}

const OWNER_ONLY: Refusal = {
  status: 403,
  body: { error: "owner_only", code: "owner_only", message: "Only the Owner can change the Owner's account." },
};

function outranks(missing: string[]): Refusal {
  return {
    status: 403,
    body: {
      error: "target_outranks_you",
      code: "target_outranks_you",
      message: `This member holds access you do not have (${missing.slice(0, 5).join(", ")}). Ask someone who holds it.`,
    },
  };
}

/** May an actor with this authority take control of a member with that one? */
export function manageRefusal(actor: Authority, target: Authority): Refusal | null {
  if (target.owner && !actor.owner) return OWNER_ONLY;
  const missing = uncoveredPermissions(actor.perms, target.perms);
  return missing.length ? outranks(missing) : null;
}

/** The lighter rule for routine account writes (status, delete, reset link): Owner and `*` accounts stay out of reach. */
export function privilegeRefusal(actor: Authority, target: Authority): Refusal | null {
  if (target.owner && !actor.owner) return OWNER_ONLY;
  if (target.perms.includes("*") && !actor.perms.includes("*")) return outranks(["*"]);
  return null;
}

/** May an actor with this authority hand out these permissions? */
export function grantRefusal(actor: Authority, granted: Iterable<string>): Refusal | null {
  const missing = uncoveredPermissions(actor.perms, granted);
  if (missing.length === 0) return null;
  return {
    status: 403,
    body: {
      error: "grant_exceeds_yours",
      code: "grant_exceeds_yours",
      message: `You can only give access you hold yourself. Missing: ${missing.slice(0, 5).join(", ")}.`,
    },
  };
}

type AuthorityRow = {
  role_name: string | null;
  role_permissions: string | null;
  position_name: string | null;
  policy_cohort: string | null;
};

export async function loadUserAuthority(env: Env, userId: number): Promise<Authority | null> {
  const row = await env.DB.prepare(
    `SELECT r.name AS role_name, r.permissions AS role_permissions,
            p.name AS position_name, pp.cohort AS policy_cohort
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN positions p ON p.id = u.position_id
       LEFT JOIN position_policy pp ON pp.position_id = u.position_id
      WHERE u.id = ?`,
  )
    .bind(userId)
    .first<AuthorityRow>();
  if (!row) return null;
  return {
    perms: effectivePermissions(row.role_permissions, row.position_name, row.policy_cohort),
    owner: isOwnerAccount(row.role_name, row.position_name),
  };
}

/** Refusal when the caller may not hand out this Role or Title: either must sit within the caller's own reach
 *  (keys, page levels, Actions-matrix capabilities, Title policy). Unknown ids are left to the caller's own 404. */
export async function assignmentRefusal(
  c: Context<{ Bindings: Env }>,
  roleId: number | null,
  positionId: number | null,
): Promise<Refusal | null> {
  const actor = actorReach(c.get("user"));
  if (roleId != null) {
    const role = await loadRoleGrant(c.env, roleId);
    if (role?.owner && !actor.owner) return OWNER_ONLY;
    const refused = role ? reachRefusal(actor, role) : null;
    if (refused) return refused;
  }
  if (positionId != null) {
    const title = await loadTitleState(c.env, positionId);
    const grant = title ? titleGrantFrom(title) : null;
    if (grant?.owner && !actor.owner) return OWNER_ONLY;
    const refused = grant ? reachRefusal(actor, grant) : null;
    if (refused) return refused;
  }
  return null;
}

/** The company boundary alone: 403 when the target sits outside the actor's companies. */
export async function targetCompanyRefusal(c: Context<{ Bindings: Env }>, targetUserId: number): Promise<Refusal | null> {
  const company = await targetWithinActorCompanies(c, targetUserId);
  return company.ok ? null : { status: 403, body: { ...company.body, code: company.body.error } };
}

async function targetRefusal(
  c: Context<{ Bindings: Env }>,
  targetUserId: number,
  rule: (actor: Authority, target: Authority) => Refusal | null,
): Promise<Refusal | null> {
  const company = await targetCompanyRefusal(c, targetUserId);
  if (company) return company;
  const target = await loadUserAuthority(c.env, targetUserId);
  if (!target) return null;
  return rule(actorAuthority(c.get("user")), target);
}

/** Company boundary plus the full permission ceiling: for writes that hand over the account (email, 2FA). */
export function targetControlRefusal(c: Context<{ Bindings: Env }>, targetUserId: number): Promise<Refusal | null> {
  return targetRefusal(c, targetUserId, manageRefusal);
}

/** Company boundary plus the Owner and `*` protection: for routine account writes. */
export function targetPrivilegeRefusal(c: Context<{ Bindings: Env }>, targetUserId: number): Promise<Refusal | null> {
  return targetRefusal(c, targetUserId, privilegeRefusal);
}

export type StepUpProof = { confirm_password?: unknown; confirm_code?: unknown };

const STEP_UP_WRONG: Refusal = { status: 422, body: { error: "step_up_failed", code: "step_up_failed", message: "Your password or code is not correct." } };

/**
 * Second-factor check before changing another member's sign-in email or PIN:
 * the actor re-enters their own password, plus their authenticator code when
 * they use 2FA. 428 asks for what is missing, decided BEFORE anything is
 * checked so it never says whether the password was right; 422 is a wrong
 * answer. Guesses are counted atomically in scm.attempt_guard (a right answer
 * refunds its slot, so only failures count); a guard error refuses.
 */
export async function stepUpRefusal(c: Context<{ Bindings: Env }>, proof: StepUpProof): Promise<Refusal | null> {
  const me = c.get("user");
  const password = typeof proof.confirm_password === "string" ? proof.confirm_password : "";
  const code = typeof proof.confirm_code === "string" ? proof.confirm_code.trim() : "";
  const row = await c.env.DB.prepare(
    `SELECT password_hash, totp_enabled, totp_secret, totp_last_step FROM users WHERE id = ?`,
  )
    .bind(me.id)
    .first<{ password_hash: string | null; totp_enabled: number | boolean | null; totp_secret: string | null; totp_last_step: number | string | null }>();
  const needsCode = !!row?.totp_enabled;
  if (!password || (needsCode && !code)) {
    return {
      status: 428,
      body: {
        error: "step_up_required",
        code: "step_up_required",
        needs_code: needsCode,
        message: needsCode ? "Confirm with your own password and the code from your authenticator app." : "Confirm with your own password to make this change.",
      },
    };
  }
  const keys = [stepUpKey(me.id)];
  let verdict;
  try {
    verdict = await reserveAttempts(c.env.DB, keys);
  } catch (e) {
    console.error("[step-up] attempt guard unavailable", e);
    return { status: 503, body: { error: "step_up_unavailable", code: "step_up_unavailable", message: "This check is unavailable right now. Try again shortly." } };
  }
  if (!verdict.allowed) {
    return { status: 429, body: { error: "too_many_attempts", code: "too_many_attempts", message: "Too many attempts. Please wait a few minutes and try again." } };
  }
  const passwordOk = !!row?.password_hash && (await verifyPassword(password, row.password_hash));
  const codeOk = passwordOk && (!needsCode || (await acceptTotpCode(c.env, me.id, row!, code)));
  if (!codeOk) {
    await writeAudit(c.env, {
      action: "auth.step_up.failed",
      entityType: "user",
      entityId: me.id,
      actorId: me.id,
      summary: "Failed password / 2FA confirmation for an account change",
      ip: clientIp(c),
    });
    return STEP_UP_WRONG;
  }
  await settleAttempts(c.env.DB, keys);
  return null;
}
