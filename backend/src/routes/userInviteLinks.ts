import { Hono, type Context } from "hono";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { Env } from "../types";
import { ownerTierGate } from "./lib/owner-tier-gate";
import { targetWithinActorCompanies } from "./lib/actor-company-gate";
import { getDb } from "../db/client";
import { invitations, roles } from "../db/schema";
import { requirePermission } from "../middleware/auth";
import { generateToken, isoIn } from "../services/auth";
import { audit } from "../services/audit";
import { emailProblem, erpProductName, inviteEmailHtml, publicUrl, sendEmail } from "../services/email";
import { getBrandingForCompany, resolveCompanyCode } from "../services/branding";
import { storedTokenKey } from "../services/storedToken";

export const INVITE_TTL_SECONDS = 60 * 60 * 24 * 14;

export const inviteExpired = (expiresAt: string): boolean => expiresAt < new Date().toISOString();

/** The company an invitation email speaks for. */
export async function activeCompanyEmailIdentity(
  env: Env,
  companyCodeVar: string | undefined,
): Promise<{ companyCode: string; productName: string }> {
  const companyCode = await resolveCompanyCode(env, companyCodeVar);
  const branding = await getBrandingForCompany(env, companyCode);
  return { companyCode, productName: erpProductName(branding) };
}

/**
 * Replace whatever invitation a person who has not joined holds with a fresh one at their current address, and
 * email it. `previousEmail` names an address they are leaving, whose links must stop working.
 */
export async function reissueInvitation(
  c: Context<{ Bindings: Env }>,
  person: { id: number; email: string; role_id: number; department_id: number | null; position_id: number | null; manager_id: number | null },
  previousEmail: string | null,
): Promise<{ email: string; email_sent: boolean; email_status: string; email_problem: string | null; invite_url: string }> {
  const db = getDb(c.env);
  await endInvitations(db, previousEmail === null ? [person.email] : [person.email, previousEmail]);
  const role = (await db.select({ name: roles.name }).from(roles).where(eq(roles.id, person.role_id)).limit(1)).at(0);
  const me = c.get("user");
  const token = generateToken();
  const inserted = await db
    .insert(invitations)
    .values({
      email: person.email,
      role_id: person.role_id,
      token: await storedTokenKey(token),
      invited_by: me.id || 0,
      expires_at: isoIn(INVITE_TTL_SECONDS),
      department_id: person.department_id,
      position_id: person.position_id,
      manager_id: person.manager_id,
    })
    .returning({ id: invitations.id });
  const identity = await activeCompanyEmailIdentity(c.env, c.get("companyCode"));
  const invite_url = publicUrl(c.env, `/invite/${token}`, identity.companyCode);
  const sent = await sendEmail(c.env, {
    to: person.email,
    subject: `You're invited to ${identity.productName}`,
    html: inviteEmailHtml({
      link: invite_url,
      roleName: role?.name ?? "a team member",
      inviterName: me.name || me.email || "Your admin",
      expiresIn: "14 days",
      productName: identity.productName,
    }),
    purpose: "member_invite",
    refType: "invitation",
    refId: inserted.at(0)?.id ?? null,
    companyCode: identity.companyCode,
  });
  await audit(c, {
    action: "user.invite",
    entityType: "user",
    entityId: person.email,
    summary: `Sent a new invitation to ${person.email}`,
    meta: { email: person.email, email_status: sent.status },
  });
  return { email: person.email, email_sent: sent.status === "sent", email_status: sent.status, email_problem: emailProblem(sent), invite_url };
}

/** Stop every waiting invitation link for these addresses. */
export async function endInvitations(db: ReturnType<typeof getDb>, emails: string[]): Promise<void> {
  for (const email of emails) {
    await db.delete(invitations).where(and(eq(invitations.email, email), isNull(invitations.accepted_at)));
  }
}

/**
 * Give an invitation a new link. Only its hash is stored, and any other invitation still waiting for the same
 * person is removed (a forgotten-password request can add one), so every earlier link stops working. An
 * expired invitation is given a new 14 days.
 */
export async function newInviteToken(db: ReturnType<typeof getDb>, invitation: { id: number; email: string; expires_at: string }): Promise<string> {
  const token = generateToken();
  await db
    .delete(invitations)
    .where(and(eq(invitations.email, invitation.email), isNull(invitations.accepted_at), ne(invitations.id, invitation.id)));
  await db.update(invitations).set({ token: await storedTokenKey(token) }).where(eq(invitations.id, invitation.id));
  if (inviteExpired(invitation.expires_at)) {
    await db.update(invitations).set({ expires_at: isoIn(INVITE_TTL_SECONDS) }).where(eq(invitations.id, invitation.id));
  }
  return token;
}

/** An invitation link takes over the invited account, so the actor must hold every company that account has. */
export async function invitedWithinActorCompanies(c: Context<{ Bindings: Env }>, email: string): Promise<{ ok: true } | { ok: false; body: { error: string; message: string } }> {
  const invited = await c.env.DB.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").bind(email).first<{ id: number | string }>();
  return invited ? targetWithinActorCompanies(c, Number(invited.id)) : { ok: true };
}

const app = new Hono<{ Bindings: Env }>();
app.use("/invitations/*", ownerTierGate("users"));

app.post("/invitations/:id/link", requirePermission("users.manage"), async (c) => {
  const id = parseInt(c.req.param("id"), 10);
  if (!id) return c.json({ error: "Invalid ID." }, 400);
  const db = getDb(c.env);
  const found = await db
    .select({ id: invitations.id, email: invitations.email, expires_at: invitations.expires_at, accepted_at: invitations.accepted_at })
    .from(invitations)
    .where(eq(invitations.id, id))
    .limit(1);
  const inv = found.at(0);
  if (!inv) return c.json({ error: "Invitation not found" }, 404);
  const gate = await invitedWithinActorCompanies(c, inv.email);
  if (!gate.ok) return c.json(gate.body, 403);
  if (inv.accepted_at) return c.json({ error: "Invitation was already accepted" }, 409);
  if (inv.expires_at < new Date().toISOString()) {
    return c.json({ error: "Invitation has expired — issue a new one instead" }, 410);
  }
  const identity = await activeCompanyEmailIdentity(c.env, c.get("companyCode"));
  const invite_url = publicUrl(c.env, `/invite/${await newInviteToken(db, inv)}`, identity.companyCode);
  await audit(c, {
    action: "user.invite_link",
    entityType: "user",
    entityId: inv.email,
    summary: `Made a new invitation link for ${inv.email}; the earlier link no longer works`,
  });
  return c.json({ invite_url });
});

export default app;
