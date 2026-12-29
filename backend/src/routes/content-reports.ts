import { Hono } from "hono";
import type { Env } from "../types";
import { requirePageAccess, requirePermission } from "../middleware/auth";
import { activeCompanySql, requireActiveCompanyId } from "../scm/lib/companyScope";
import { canUseAssistant } from "../services/assistant-scope";
import type { AuthUser } from "../services/auth";
import { usersHoldingPermission, usersOnDeskFor } from "../services/permissionHolders";
import { postPersonalNotice } from "../services/personalNotice";
import { visibleProjectActivity } from "./lib/project-activity-visibility";
import { isSalesReportNote } from "./lib/sales-report-bills";

/** Reports about staff messages and AI answers, and the chat rules acceptance (docs/modules/content-reports.md). */
export const REPORT_REASONS = {
  rude: "Rude or threatening",
  sexual: "Sexual",
  spam: "Not work related or spam",
  other: "Something else",
} as const;
type Reason = keyof typeof REPORT_REASONS;

export const REPORTS_PER_HOUR = 20;

const app = new Hono<{ Bindings: Env }>();

const userOf = (c: { get: (k: string) => unknown }) => c.get("user") as AuthUser;

app.get("/rules", async (c) => {
  const row = await c.env.DB.prepare(`SELECT 1 AS ok FROM content_rule_agreements WHERE user_id = ?`)
    .bind(userOf(c).id)
    .first<{ ok: number }>();
  return c.json({ agreed: !!row });
});

app.post("/rules/agree", async (c) => {
  await c.env.DB.prepare(`INSERT INTO content_rule_agreements (user_id) VALUES (?) ON CONFLICT (user_id) DO NOTHING`)
    .bind(userOf(c).id)
    .run();
  return c.json({ agreed: true });
});

type Report = {
  companyId: number;
  surface: "project_chat" | "assistant";
  target: "message" | "person";
  messageRef: string;
  projectId: number | null;
  reportedUserId: number | null;
  reportedName: string | null;
  excerpt: string;
  reason: Reason;
  note: string | null;
};

const isReason = (v: unknown): v is Reason => typeof v === "string" && Object.hasOwn(REPORT_REASONS, v);

async function bodyOf(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown> | null> {
  try {
    return (await c.req.json()) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

async function readBody(c: { req: { json: () => Promise<unknown> } }) {
  const body = await bodyOf(c);
  const reason = body?.reason;
  if (!body || !isReason(reason)) return null;
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
  return { body, reason, note: note || null };
}

async function file(env: Env, reporterId: number, r: Report): Promise<"sent" | "limited"> {
  const repeat = await env.DB.prepare(
    r.target === "person"
      ? `SELECT 1 AS ok FROM content_reports
          WHERE reporter_user_id = ? AND target_kind = 'person' AND company_id = ? AND reported_user_id = ? AND handled_at IS NULL`
      : `SELECT 1 AS ok FROM content_reports
          WHERE reporter_user_id = ? AND target_kind = 'message' AND surface = ? AND message_ref = ?`,
  )
    .bind(...(r.target === "person" ? [reporterId, r.companyId, r.reportedUserId] : [reporterId, r.surface, r.messageRef]))
    .first<{ ok: number }>();
  if (repeat) return "sent";

  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const recent = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM content_reports WHERE reporter_user_id = ? AND created_at > ?`,
  )
    .bind(reporterId, since)
    .first<{ n: number | string }>();
  if (Number(recent?.n ?? 0) >= REPORTS_PER_HOUR) return "limited";

  const made = await env.DB.prepare(
    `INSERT INTO content_reports
       (company_id, surface, target_kind, message_ref, project_id, reported_user_id, reporter_user_id, reason, note, excerpt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (reporter_user_id, surface, target_kind, message_ref) DO NOTHING
     RETURNING id`,
  )
    .bind(
      r.companyId, r.surface, r.target, r.messageRef, r.projectId,
      r.reportedUserId, reporterId, r.reason, r.note, r.excerpt,
    )
    .first<{ id: number }>();
  if (made) await tellManagers(env, made.id, r);
  return "sent";
}

async function tellManagers(env: Env, reportId: number, r: Report): Promise<void> {
  try {
    const others = (ids: number[]) => ids.filter((id) => id !== r.reportedUserId);
    let to = others((await usersOnDeskFor(env, "users.manage", { companyId: r.companyId })).userIds);
    if (to.length === 0) to = others(await usersHoldingPermission(env, "*", { companyId: r.companyId }));
    const title =
      r.surface === "assistant" ? "An AI answer was reported"
      : r.target === "person" ? "A person was reported in a project chat"
      : "A chat message was reported";
    await postPersonalNotice(env, {
      userIds: to,
      category: "WARNING",
      title,
      body: [
        r.reportedName ? `About: ${r.reportedName}` : null,
        `Reason: ${REPORT_REASONS[r.reason]}`,
        r.note ? `Note: ${r.note}` : null,
        `Message: ${r.excerpt.slice(0, 200)}`,
        "Open Team, then Staff reports.",
      ].filter(Boolean).join("\n"),
      source: `content_report:${r.companyId}:${reportId}`,
      expiresDays: 30,
    });
  } catch (e) {
    console.error("[content-report] notice failed:", (e as Error).message);
  }
}

const SENT = { ok: true, message: "Thank you. Your report was sent to the management." };
const TOO_MANY = { error: "You have sent many reports. Please try again later." };
const SALES_EXCERPT = "Sales report message. Open the project to read it.";
const SALES_NOT_HERE = {
  error: "This message holds sales numbers, so it cannot be removed here. Ask Finance or the Sales Director to void it in the project.",
};
const GONE = { error: "That message could not be found." };

app.post("/project-chat", requirePageAccess("projects.list"), async (c) => {
  const user = userOf(c);
  const input = await readBody(c);
  const activityId = Number(input?.body.activityId);
  const target = input?.body.target === "person" ? "person" : "message";
  if (!input || !Number.isInteger(activityId) || activityId <= 0) return c.json({ error: "Choose a reason." }, 400);
  const company = requireActiveCompanyId(c);
  if (!company.ok) return c.json(company.refusal, 409);

  const found = await c.env.DB.prepare(
    `SELECT act.action, act.note, act.user_id, act.project_id, u.name AS user_name
       FROM project_activity act
       JOIN projects p ON p.id = act.project_id
       LEFT JOIN users u ON u.id = act.user_id
      WHERE act.id = ? AND act.action = 'note' AND act.archived_at IS NULL${activeCompanySql(c, "p.company_id")}`,
  )
    .bind(activityId)
    .first<{ action: string; note: string | null; user_id: number | null; project_id: number; user_name: string | null }>();
  const shown = found ? await visibleProjectActivity(c.env, user, [found], (e) => Number(e.project_id)) : [];
  if (shown.length === 0) return c.json(GONE, 404);
  const row = shown[0];
  const author = row.user_id == null ? null : Number(row.user_id);
  if (author === user.id) return c.json({ error: "You cannot report your own message." }, 400);
  if (target === "person" && author == null) return c.json({ error: "This message has no sender to report." }, 400);

  const outcome = await file(c.env, user.id, {
    companyId: company.companyId,
    surface: "project_chat",
    target,
    messageRef: String(activityId),
    projectId: Number(row.project_id),
    reportedUserId: author,
    reportedName: row.user_name,
    excerpt: isSalesReportNote(row.note) ? SALES_EXCERPT : (row.note ?? "").slice(0, 1000),
    reason: input.reason,
    note: input.note,
  });
  return outcome === "limited" ? c.json(TOO_MANY, 429) : c.json(SENT);
});

app.post("/assistant", async (c) => {
  const user = userOf(c);
  if (!canUseAssistant(user)) return c.json({ error: "The assistant is not available for your role." }, 403);
  const input = await readBody(c);
  const messageId = typeof input?.body.messageId === "string" ? input.body.messageId : "";
  if (!input || !messageId) return c.json({ error: "Choose a reason." }, 400);
  const company = requireActiveCompanyId(c);
  if (!company.ok) return c.json(company.refusal, 409);

  const answer = await c.env.DB.prepare(
    `SELECT content FROM assistant_messages WHERE id = ? AND user_id = ? AND role = 'assistant'`,
  )
    .bind(messageId, String(user.id))
    .first<{ content: string }>();
  if (!answer) return c.json(GONE, 404);

  const outcome = await file(c.env, user.id, {
    companyId: company.companyId,
    surface: "assistant",
    target: "message",
    messageRef: messageId,
    projectId: null,
    reportedUserId: null,
    reportedName: null,
    excerpt: answer.content.slice(0, 1000),
    reason: input.reason,
    note: input.note,
  });
  return outcome === "limited" ? c.json(TOO_MANY, 429) : c.json(SENT);
});

app.get("/", requirePermission("users.manage"), async (c) => {
  const company = requireActiveCompanyId(c);
  if (!company.ok) return c.json(company.refusal, 409);
  const rows = await c.env.DB.prepare(
    `SELECT r.id, r.surface, r.target_kind, r.project_id, r.reason, r.note, r.excerpt, r.created_at, r.handled_at,
            reported.name AS reported_name, reporter.name AS reporter_name
       FROM content_reports r
       LEFT JOIN users reported ON reported.id = r.reported_user_id
       LEFT JOIN users reporter ON reporter.id = r.reporter_user_id
      WHERE r.company_id = ? AND (r.reported_user_id IS NULL OR r.reported_user_id <> ?)
      ORDER BY (r.handled_at IS NOT NULL), r.created_at DESC
      LIMIT 200`,
  )
    .bind(company.companyId, userOf(c).id)
    .all<{ reason: string }>();
  return c.json({
    data: rows.results.map((r) => ({ ...r, reason_label: isReason(r.reason) ? REPORT_REASONS[r.reason] : r.reason })),
  });
});

app.post("/:id/done", requirePermission("users.manage"), async (c) => {
  const user = userOf(c);
  const company = requireActiveCompanyId(c);
  if (!company.ok) return c.json(company.refusal, 409);
  const body = await bodyOf(c);
  const id = Number(c.req.param("id")) || 0;
  if (body?.remove === true) {
    // Sales figures are read from these messages; only the project's own void, with its own people and trail, may drop one.
    const message = await c.env.DB.prepare(
      `SELECT act.note FROM content_reports r
         JOIN project_activity act ON r.surface = 'project_chat' AND r.message_ref = CAST(act.id AS text)
        WHERE r.id = ? AND r.company_id = ? AND act.archived_at IS NULL
          AND (r.reported_user_id IS NULL OR r.reported_user_id <> ?)`,
    )
      .bind(id, company.companyId, user.id)
      .first<{ note: string | null }>();
    if (isSalesReportNote(message?.note)) return c.json(SALES_NOT_HERE, 409);
  }
  const report = await c.env.DB.prepare(
    `UPDATE content_reports SET handled_at = now(), handled_by = ?
      WHERE id = ? AND company_id = ? AND (reported_user_id IS NULL OR reported_user_id <> ?)
      RETURNING surface, target_kind, message_ref`,
  )
    .bind(user.id, id, company.companyId, user.id)
    .first<{ surface: string; target_kind: string; message_ref: string }>();
  if (!report) return c.json({ error: "That report could not be found." }, 404);
  if (body?.remove === true && report.surface === "project_chat") {
    await c.env.DB.prepare(
      `UPDATE project_activity SET archived_at = datetime('now')
        WHERE id = ? AND action = 'note' AND archived_at IS NULL
          AND EXISTS (SELECT 1 FROM projects p WHERE p.id = project_activity.project_id AND p.company_id = ?)`,
    )
      .bind(Number(report.message_ref), company.companyId)
      .run();
  }
  return c.json({ ok: true });
});

export default app;
