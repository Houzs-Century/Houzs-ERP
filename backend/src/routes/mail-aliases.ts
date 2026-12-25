import { Hono } from "hono";
import type { Env } from "../types";
import { activeCompanyId, activeCompanySql } from "../scm/lib/companyScope";
import { getBrandingForCompany } from "../services/branding";
import { isMailAdmin } from "./mail-center";

const app = new Hono<{ Bindings: Env }>();
const NOT_ADMIN = "You do not have permission to manage the Mail Center.";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type AliasRow = { id: string; address_id: string; alias: string; created_at: string | null };
const toApi = (r: AliasRow) => ({ id: r.id, addressId: r.address_id, alias: r.alias, createdAt: r.created_at ?? "" });

app.get("/aliases", async (c) => {
  if (!isMailAdmin(c.get("user"))) return c.json({ error: NOT_ADMIN }, 403);
  c.header("Cache-Control", "no-store");
  const res = await c.env.DB.prepare(
    `SELECT id, address_id, alias, created_at FROM email_address_aliases WHERE 1=1${activeCompanySql(c)} ORDER BY alias ASC`,
  ).all<AliasRow>();
  return c.json(res.results.map(toApi));
});

app.post("/addresses/:id/aliases", async (c) => {
  if (!isMailAdmin(c.get("user"))) return c.json({ error: NOT_ADMIN }, 403);
  const companyId = activeCompanyId(c);
  if (companyId == null) return c.json({ error: "Pick a company first." }, 400);
  const addressId = c.req.param("id");
  const body = await c.req.json<{ alias?: string }>().catch(() => ({}) as { alias?: string });
  const alias = (body.alias ?? "").trim().toLowerCase();
  if (!alias || !EMAIL_RE.test(alias)) return c.json({ error: "invalid email address" }, 400);

  const mailbox = await c.env.DB.prepare(
    `SELECT id, address FROM email_addresses WHERE id = ?${activeCompanySql(c)} LIMIT 1`,
  )
    .bind(addressId)
    .first<{ id: string; address: string }>();
  if (!mailbox) return c.json({ error: "address not found" }, 404);

  const branding = await getBrandingForCompany(c.env, companyId);
  const domain = (branding.email.split("@")[1] || "").trim().toLowerCase();
  if (!domain) return c.json({ error: "Set this company's email in Settings -> Branding first; it defines the mailbox domain." }, 400);
  if (!alias.endsWith(`@${domain}`)) return c.json({ error: `alias must end with @${domain}` }, 400);

  // company-scope: an address is the inbound routing key and is unique across companies, so a clash is looked for in every company.
  const isMailbox = await c.env.DB.prepare(`SELECT 1 AS hit FROM email_addresses WHERE lower(address) = ? LIMIT 1`)
    .bind(alias)
    .first<{ hit: number }>();
  if (isMailbox) return c.json({ error: "That address is already a mailbox." }, 409);
  // company-scope: same reason, an alias is unique across companies.
  const isAlias = await c.env.DB.prepare(`SELECT 1 AS hit FROM email_address_aliases WHERE lower(alias) = ? LIMIT 1`)
    .bind(alias)
    .first<{ hit: number }>();
  if (isAlias) return c.json({ error: "That address is already an alias of a mailbox." }, 409);

  const row: AliasRow = { id: crypto.randomUUID(), address_id: mailbox.id, alias, created_at: new Date().toISOString() };
  try {
    await c.env.DB.prepare(
      `INSERT INTO email_address_aliases (id, address_id, alias, company_id, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(row.id, row.address_id, row.alias, companyId, row.created_at, c.get("userId") ?? null)
      .run();
  } catch (e) {
    console.error("[mail-center] alias insert failed:", e);
    return c.json({ error: "That address is already an alias of a mailbox." }, 409);
  }
  return c.json(toApi(row), 201);
});

app.delete("/addresses/:id/aliases/:aliasId", async (c) => {
  if (!isMailAdmin(c.get("user"))) return c.json({ error: NOT_ADMIN }, 403);
  const res = await c.env.DB.prepare(
    `DELETE FROM email_address_aliases WHERE id = ? AND address_id = ?${activeCompanySql(c)}`,
  )
    .bind(c.req.param("aliasId"), c.req.param("id"))
    .run();
  if (!res.meta.changes) return c.json({ error: "alias not found" }, 404);
  return c.json({ ok: true });
});

export default app;
