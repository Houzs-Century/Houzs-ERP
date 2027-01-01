import type { Context } from "hono";
import type { Env } from "../../types";
import { activeCompanySql } from "../../scm/lib/companyScope";
import type { AuthUser } from "../../services/auth";
import { scopeSalesReportsForUser } from "../../services/orgScope";
import { meetsLevel } from "../../services/pageAccess";
import { hasPermission } from "../../services/permissions";
import { getPmsAccess, isDirectorUser, isFinanceViewer, isSensitiveChecklistItem } from "../../services/pmsAccess";
import { isCrewScopedUser } from "../../services/projectGates";
import { getUserPhasesOnProject } from "../../services/projects";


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
  "mail-outbox/", "mail/", "hr-punch/", "hr-leave/", "user/", "memos/", "assr/",
  "announcements/", "fleet/", "branding/", "driver/", "system-upgrade/",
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

type FileRecord = { projectId: number; itemTitle: string | null };

/**
 * GET /api/projects/attachments/:key: a file is answered only to somebody who
 * may open the record it hangs on. The caller needs the Projects page or a crew
 * seat on the event; crew-only staff need the seat, except for the pictures the
 * Defect List shows everybody; receipts and payment proofs need the finance or
 * payment right; a sales report follows the report's own team scope.
 */
export async function refuseProjectFileKey(
  c: { env: Env; get(key: string): unknown; json: Context["json"] },
  key: string,
): Promise<Response | null> {
  const foreign = await refuseForeignAttachmentKey(c, key);
  if (foreign) return foreign;
  const user = c.get("user") as AuthUser | null | undefined;
  const records = await recordsOfFileKey(c, key);
  for (const record of records) {
    if (user && (await mayOpenFile(c, user, key, record))) return null;
  }
  return c.json({ error: "You cannot open this file. Ask the office if you need it." }, 404);
}

async function recordsOfFileKey(c: { env: Env; get(key: string): unknown }, key: string): Promise<FileRecord[]> {
  const k = classifyAttachmentKey(key);
  if (k.kind === "project") return [{ projectId: k.projectId, itemTitle: null }];
  if (k.kind === "checklist") {
    // company-scope: refuseForeignAttachmentKey already proved this checklist row is in the active company
    const item = await c.env.DB.prepare(`SELECT project_id, title FROM project_checklist WHERE id = ?`)
      .bind(k.itemId)
      .first<{ project_id: number; title: string | null }>();
    return item ? [{ projectId: Number(item.project_id), itemTitle: item.title }] : [];
  }
  if (k.kind !== "other" || !key.startsWith("slips/")) return [];
  const coSql = activeCompanySql(c, "p.company_id");
  const filed = await c.env.DB.prepare(
    `SELECT pp.project_id FROM project_phase_photos pp
      WHERE pp.r2_key = ?${coSql ? ` AND EXISTS (SELECT 1 FROM projects p WHERE p.id = pp.project_id${coSql})` : ""}`,
  )
    .bind(key)
    .all<{ project_id: number }>();
  return filed.results.map((r) => ({ projectId: Number(r.project_id), itemTitle: null }));
}

async function mayOpenFile(
  c: { env: Env; get(key: string): unknown },
  user: AuthUser,
  key: string,
  record: FileRecord,
): Promise<boolean> {
  const { projectId, itemTitle } = record;
  if (hasPermission(user.permissions_set, "*")) return true;
  const page = (name: string) => name in user.page_access && meetsLevel(user.page_access[name], "partial");
  const onPage = page("projects.list") || page("projects.finances") || isFinanceViewer(user) || isDirectorUser(user);
  const crewOnly = isCrewScopedUser(user);
  const onDefectList = !!itemTitle && /^defect (list|item)/i.test(itemTitle);
  if (!onPage || (crewOnly && !onDefectList)) {
    const phases = await getUserPhasesOnProject(c.env, projectId, user.id, user.name);
    if (phases.length === 0) return false;
  }

  const finance = /^projects\/\d+\/ledger-/.test(key);
  const payment = /^projects\/\d+\/payment-/.test(key);
  const sensitive = user.position_id != null && isSensitiveChecklistItem({ title: itemTitle });
  if (finance || payment || sensitive) {
    // company-scope: refuseForeignAttachmentKey (or the slip lookup above) already proved this project is in the active company
    const project = await c.env.DB.prepare(`SELECT pic_id, created_by FROM projects WHERE id = ?`)
      .bind(projectId)
      .first<{ pic_id: number | null; created_by: number | null }>();
    if (!project) return false;
    const pms = getPmsAccess(user, project);
    if (finance && !pms.canFinancial && !isFinanceViewer(user)) return false;
    if (payment && !pms.canPayment && !isFinanceViewer(user)) return false;
    if (sensitive && !pms.canSensitive) return false;
  }

  if (!/^projects\/\d+\/sales-report-/.test(key)) return true;
  if (isFinanceViewer(user) || hasPermission(user.permissions_set, "service_cases.manage")) return true;
  // company-scope: the key names a project refuseForeignAttachmentKey already proved is in the active company
  const reports = await c.env.DB.prepare(`SELECT uploaded_by FROM project_sales_reports WHERE project_id = ? AND r2_key = ?`)
    .bind(projectId, key)
    .all<{ uploaded_by: number | null }>();
  const rows = reports.results;
  return rows.length === 0 || (await scopeSalesReportsForUser(c.env, user.id, rows, false)).length > 0;
}
