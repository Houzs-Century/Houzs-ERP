import type { Context } from "hono";
import type { Env } from "../../types";
import { activeCompanySql } from "../../scm/lib/companyScope";
import type { AuthUser } from "../../services/auth";
import { getPmsAccess } from "../../services/pmsAccess";
import { isCrewScopedUser } from "../../services/projectGates";
import { getUserPhasesOnProject } from "../../services/projects";
import { hasPermission } from "../../services/permissions";
import { meetsLevel, type AccessLevel } from "../../services/pageAccess";


const CHILD_COMPANY_SHAPE = {
  project_finance_lines: "own",
  project_checklist: "own",
  project_checklist_sections: "own",
  project_checklist_attachments: "own",
  project_checklist_comments: "own",
  project_stock_transfers: "parent",
  project_defects: "parent",
  project_sales_reports: "parent",
  project_team: "parent",
  project_attachments: "parent",
} as const;
type ChildTable = keyof typeof CHILD_COMPANY_SHAPE;

/**
 * Refuse when `childId` names a row of `table` that is not in the caller's
 * active company. Returns a 404 Response to return as-is, or null to proceed.
 *
 * 404, not 403, and the same body as a genuinely missing row: confirming that
 * someone else's id exists is itself a leak (the NOT_THIS_COMPANY rule in
 * scm/lib/companyScope.ts). Call it BEFORE any other probe in the handler, so a
 * foreign id cannot be used to ask what state that row is in either.
 */
export async function refuseForeignChild(
  c: { env: Env; get(key: string): unknown; json: Context["json"] },
  table: ChildTable,
  childId: number | string,
): Promise<Response | null> {
  const coSql = activeCompanySql(c);
  if (!coSql) return null;
  const sql =
    CHILD_COMPANY_SHAPE[table] === "own"
      ? `SELECT 1 AS ok FROM ${table} WHERE id = ?${coSql}`
      : `SELECT 1 AS ok FROM ${table} t WHERE t.id = ? AND EXISTS (` +
        `SELECT 1 FROM projects p WHERE p.id = t.project_id${activeCompanySql(c, "p.company_id")})`;
  const row = await c.env.DB.prepare(sql).bind(childId).first<{ ok: number }>();
  return row ? null : c.json({ error: "Not found" }, 404);
}

/**
 * The PARENT half of the same rule, for the `/:id/<child>` CREATE routes. They
 * bind `:id` as project_id on the INSERT and never asked whether that project is
 * ours, so a row could be filed under the other company's event — where the
 * scoped read never shows it again, which is the worst kind of write to lose.
 * Same 404-not-403 reasoning as above; same degrade.
 */
export async function refuseForeignProject(
  c: { env: Env; get(key: string): unknown; json: Context["json"] },
  projectId: number | string,
): Promise<Response | null> {
  const coSql = activeCompanySql(c);
  if (!coSql) return null;
  const row = await c.env.DB.prepare(
    `SELECT 1 AS ok FROM projects WHERE id = ?${coSql}`,
  )
    .bind(projectId)
    .first<{ ok: number }>();
  return row ? null : c.json({ error: "Not found" }, 404);
}

export const FOREIGN_ATTACHMENT_PREFIXES = [
  "mail-outbox/", "mail/", "hr-punch/", "user/", "memos/", "assr/",
  "announcements/", "fleet/", "branding/", "driver/",
] as const;

export type AttachmentKeyClass =
  | { kind: "foreign" }
  | { kind: "project"; projectId: number }
  | { kind: "checklist"; itemId: number }
  | { kind: "other" };

export function classifyAttachmentKey(key: string): AttachmentKeyClass {
  if (key.includes("..") || FOREIGN_ATTACHMENT_PREFIXES.some((p) => key.startsWith(p))) return { kind: "foreign" };
  const project = /^(?:projects|project-phase-photos)\/(\d+)\//.exec(key);
  if (project) return { kind: "project", projectId: Number(project[1]) };
  const task = /^task-attach\/(\d+)\//.exec(key);
  if (task) return { kind: "checklist", itemId: Number(task[1]) };
  return { kind: "other" };
}

/** 404 Response when the key is another module's object or another company's project file; null to serve it. */
export async function refuseForeignAttachmentKey(
  c: { env: Env; get(key: string): unknown; json: Context["json"] },
  key: string,
): Promise<Response | null> {
  const k = classifyAttachmentKey(key);
  if (k.kind === "foreign") return c.json({ error: "Not found" }, 404);
  if (k.kind === "project") return refuseForeignProject(c, k.projectId);
  if (k.kind === "checklist") return refuseForeignChild(c, "project_checklist", k.itemId);
  return null;
}

/** A phase-photo object of this event and phase, as PUT /:id/phase-photos/upload names it. */
export function isPhasePhotoKey(key: string, projectId: number, phase: string): boolean {
  return !key.includes("..") && key.startsWith(`project-phase-photos/${projectId}/${phase}/`);
}

type FileGateUser = AuthUser | null | undefined;

/**
 * Security audit ERP-06 (2026-12-15): GET /api/projects/attachments/:key serves
 * project files only (an allow-list, not the old deny-list), each checked
 * against its record: the project's company, the Projects page or a crew seat
 * on the event, crew scoping for crew-only staff,
 * and the finance / payment section rules of the project detail page.
 */
export async function refuseProjectFileKey(
  c: { env: Env; get(key: string): unknown; json: Context["json"] },
  key: string,
): Promise<Response | null> {
  const notFound = () => c.json({ error: "Not found" }, 404);
  const k = classifyAttachmentKey(key);
  let projectId: number;
  if (k.kind === "project") {
    projectId = k.projectId;
  } else if (k.kind === "checklist") {
    const foreign = await refuseForeignChild(c, "project_checklist", k.itemId);
    if (foreign) return foreign;
    // company-scope: refuseForeignChild above already proved this row is in the caller's companies
    const item = await c.env.DB.prepare(`SELECT project_id FROM project_checklist WHERE id = ?`)
      .bind(k.itemId)
      .first<{ project_id: number }>();
    if (!item) return notFound();
    projectId = Number(item.project_id);
  } else {
    return notFound();
  }
  const foreign = await refuseForeignProject(c, projectId);
  if (foreign) return foreign;
  const user = c.get("user") as FileGateUser;
  if (!user) return notFound();
  const pageOk = hasPermission(user.permissions_set ?? user.permissions ?? [], "*")
    || meetsLevel((user.page_access?.["projects.list"] ?? "none") as AccessLevel, "partial");
  if (!pageOk || isCrewScopedUser(user)) {
    const phases = await getUserPhasesOnProject(c.env, projectId, user.id, user.name);
    if (phases.length === 0) return notFound();
  }
  const finance = /^projects\/\d+\/ledger-/.test(key);
  const payment = /^projects\/\d+\/payment-/.test(key);
  if ((finance || payment) && user?.position_id != null) {
    // company-scope: refuseForeignProject above already proved this project is in the caller's companies
    const project = await c.env.DB.prepare(`SELECT pic_id, created_by FROM projects WHERE id = ?`)
      .bind(projectId)
      .first<{ pic_id: number | null; created_by: number | null }>();
    if (!project) return notFound();
    const pms = getPmsAccess(user, project);
    if ((finance && !pms.canFinancial) || (payment && !pms.canPayment)) return notFound();
  }
  return null;
}
