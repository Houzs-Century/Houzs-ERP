import type { Context } from "hono";
import type { Env } from "../../types";
import { allowedCompanyIds } from "../../scm/lib/companyScope";

type Gate = { ok: true } | { ok: false; body: { error: string; message: string } };

const UNREAD: Gate = {
  ok: false,
  body: {
    error: "companies_unread",
    message: "The companies you work in could not be read just now. Please try again.",
  },
};

const NOT_YOURS: Gate = {
  ok: false,
  body: {
    error: "not_in_your_companies",
    message:
      "That account belongs to a company you are not assigned to. Ask someone who holds it, or have your own access extended first.",
  },
};

const actorCompanies = (c: Context<{ Bindings: Env }>): number[] | undefined =>
  c.get("companyGrantsUnread") === true ? undefined : allowedCompanyIds(c);

async function companiesOf(c: Context<{ Bindings: Env }>, userId: number): Promise<number[]> {
  const r = await c.env.DB.prepare(`SELECT company_id FROM user_companies WHERE user_id = ?`)
    .bind(userId)
    .all<{ company_id: number | string }>();
  return (r.results ?? []).map((x) => Number(x.company_id)).filter((n) => Number.isFinite(n) && n > 0);
}

/**
 * Owner decision 2026-08-19: the ACTOR's granted companies are the boundary on
 * any route that hands the caller control of someone else's account, never the
 * active company. Reasoning and the two deliberate edge cases live in
 * docs/modules/team-members.md, "Taking over an account".
 *
 * The rule is the one PUT /users/:id/companies already enforces — a grantor can
 * only ever pass on what they hold — so the target's companies must be a SUBSET
 * of the actor's.
 */
export async function targetWithinActorCompanies(c: Context<{ Bindings: Env }>, targetUserId: number): Promise<Gate> {
  const mine = actorCompanies(c);
  if (mine === undefined) return UNREAD;
  const theirs = await companiesOf(c, targetUserId);
  return theirs.length > 0 && theirs.every((id) => mine.includes(id)) ? { ok: true } : NOT_YOURS;
}

/**
 * For a member's ordinary details (name, phone, department, status, company list): one company in common is
 * enough, so a person who works in both companies can still be looked after by either. A member with no company
 * at all is edited only by someone who holds every company.
 */
export async function targetSharesActorCompany(c: Context<{ Bindings: Env }>, targetUserId: number): Promise<Gate> {
  const mine = actorCompanies(c);
  if (mine === undefined) return UNREAD;
  const theirs = await companiesOf(c, targetUserId);
  const every = c.get("companies") ?? [];
  const ok = theirs.length > 0 ? theirs.some((id) => mine.includes(id)) : every.length > 0 && every.every((co) => mine.includes(co.id));
  return ok ? { ok: true } : NOT_YOURS;
}

/** The companies whose waiting invitations the actor may list, or null when they could not be read. */
export const readableInviteCompanies = (c: Context<{ Bindings: Env }>): number[] | null => actorCompanies(c) ?? null;
