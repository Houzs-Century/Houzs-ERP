import { Hono } from "hono";
import type { Context } from "hono";
import type { Env } from "../types";
import { activeCompanyCodePred } from "../scm/lib/companyScope";
import { canSendFrom, getMailScope, isMailAdmin } from "./mail-center";

/** HC-0307: queue a failed mail again, unchanged; the 5-minute drain sends it. */
const app = new Hono<{ Bindings: Env }>();

type Refusal = { status: 403 | 404 | 409; reason: string };

async function refusal(c: Context<{ Bindings: Env }>, id: string): Promise<Refusal | null> {
  const co = activeCompanyCodePred(c);
  const row = await c.env.DB.prepare(
    `SELECT to_address, subject, body_html, from_address, status, attachments, last_error, created_at
       FROM email_outbox WHERE id = ?${co.sql} LIMIT 1`,
  )
    .bind(id, ...co.binds)
    .first<{
      to_address: string;
      subject: string;
      body_html: string | null;
      from_address: string | null;
      status: string;
      attachments: string | null;
      last_error: string | null;
      created_at: string;
    }>();
  if (!row) return { status: 404, reason: "Email not found." };

  if (!isMailAdmin(c.get("user"))) {
    const from = (row.from_address ?? "").match(/<([^>]+)>/)?.[1] ?? row.from_address ?? "";
    if (!from || !(await canSendFrom(c, await getMailScope(c), from))) {
      return { status: 403, reason: "You cannot send from the mailbox this email was sent from." };
    }
  }
  if (row.status !== "failed") return { status: 409, reason: "This email is already sent or queued." };
  // HC-0307: "[not retried: ...]" rows were failed before their attachments were stored.
  if (!row.attachments && (row.last_error ?? "").includes("[not retried:")) {
    return { status: 409, reason: "No attachments were kept for this email, so it may go out incomplete. Write it again." };
  }
  const copy = await c.env.DB.prepare(
    `SELECT id FROM email_outbox
      WHERE id <> ? AND to_address = ? AND subject = ? AND COALESCE(body_html, '') = ?
        AND status IN ('sent', 'pending') AND created_at >= ?${co.sql} LIMIT 1`,
  )
    .bind(id, row.to_address, row.subject, row.body_html ?? "", row.created_at, ...co.binds)
    .first<{ id: string }>();
  if (copy) return { status: 409, reason: "The same email was already sent or queued after this one." };
  return null;
}

app.get("/outbox/:id/resend", async (c) => {
  const no = await refusal(c, c.req.param("id"));
  return c.json({ canResend: !no, reason: no?.reason ?? null });
});

app.post("/outbox/:id/resend", async (c) => {
  const id = c.req.param("id");
  const no = await refusal(c, id);
  if (no) return c.json({ error: no.reason }, no.status);
  const co = activeCompanyCodePred(c);
  const queued = await c.env.DB.prepare(
    `UPDATE email_outbox SET status = 'pending', attempts = 0, last_error = NULL, claimed_at = NULL, failed_at = NULL, closed_at = NULL, closed_by = NULL
      WHERE id = ? AND status = 'failed'${co.sql} RETURNING id`,
  )
    .bind(id, ...co.binds)
    .first<{ id: string }>();
  if (!queued) return c.json({ error: "This email is already sent or queued." }, 409);
  return c.json({ ok: true });
});

export default app;
