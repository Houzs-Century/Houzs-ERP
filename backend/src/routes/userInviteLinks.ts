import { Hono } from "hono";
import { eq } from "drizzle-orm";
import type { Env } from "../types";
import { getDb } from "../db/client";
import { invitations } from "../db/schema";
import { requirePermission } from "../middleware/auth";
import { generateToken } from "../services/auth";
import { audit } from "../services/audit";
import { erpProductName, publicUrl } from "../services/email";
import { getBrandingForCompany, resolveCompanyCode } from "../services/branding";
import { storedTokenKey } from "../services/storedToken";

/** The company an invitation email speaks for. */
export async function activeCompanyEmailIdentity(
  env: Env,
  companyCodeVar: string | undefined,
): Promise<{ companyCode: string; productName: string }> {
  const companyCode = await resolveCompanyCode(env, companyCodeVar);
  const branding = await getBrandingForCompany(env, companyCode);
  return { companyCode, productName: erpProductName(branding) };
}

/** Give an invitation a new link. Only its hash is stored, so the earlier link stops working. */
export async function newInviteToken(db: ReturnType<typeof getDb>, invitationId: number): Promise<string> {
  const token = generateToken();
  await db.update(invitations).set({ token: await storedTokenKey(token) }).where(eq(invitations.id, invitationId));
  return token;
}

const app = new Hono<{ Bindings: Env }>();

/** Copy Link on the Pending Invitations list. */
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
  if (inv.accepted_at) return c.json({ error: "Invitation was already accepted" }, 409);
  if (inv.expires_at < new Date().toISOString()) {
    return c.json({ error: "Invitation has expired — issue a new one instead" }, 410);
  }
  const identity = await activeCompanyEmailIdentity(c.env, c.get("companyCode"));
  const invite_url = publicUrl(c.env, `/invite/${await newInviteToken(db, inv.id)}`, identity.companyCode);
  await audit(c, {
    action: "user.invite_link",
    entityType: "user",
    entityId: inv.email,
    summary: `Made a new invitation link for ${inv.email}; the earlier link no longer works`,
  });
  return c.json({ invite_url });
});

export default app;
