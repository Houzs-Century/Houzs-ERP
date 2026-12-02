// Owner 2026-11-30 ("melvin update dlm chat box ... why project didnt detect new amount"):
// when a note posts and the author is admitted by canSaveSalesReport AND the message is a
// summary-only report (no bills, positive Total), write project_finance.total_sales to that
// Total immediately — the client-side auto-apply was gated on canWriteProjectFinance, which a
// Sales Person does not hold, so Melvin's RM207,258 sat under a Set-Total button nobody clicked.
import type { Env } from "../types";
import { parseSalesReport, summaryTotalOf } from "../scm/shared/sales-report-parse";
import { fmtSen } from "../scm/shared/format";
import { canSaveSalesReport } from "../routes/lib/sales-report-bills";
import { logProjectActivity } from "./projects";

type UserMeta = {
  email: string | null;
  position_name: string | null;
  role_name: string | null;
};

async function loadUser(env: Env, userId: number): Promise<UserMeta | null> {
  const row = await env.DB.prepare(
    `SELECT u.email, p.name AS position_name, r.name AS role_name
       FROM users u
       LEFT JOIN positions p ON p.id = u.position_id
       LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.id = ?`,
  )
    .bind(userId)
    .first<{ email: string | null; position_name: string | null; role_name: string | null }>();
  return row ? { email: row.email, position_name: row.position_name, role_name: row.role_name } : null;
}

async function loadAttendeeEmails(env: Env, projectId: number): Promise<Set<string>> {
  const rows = await env.DB.prepare(
    `SELECT LOWER(TRIM(u.email)) AS email
       FROM project_sales_attendees psa
       JOIN sales_reps sr ON sr.id = psa.sales_rep_id
       JOIN users u ON u.id = sr.user_id
      WHERE psa.project_id = ?
        AND u.email IS NOT NULL`,
  )
    .bind(projectId)
    .all<{ email: string | null }>();
  const out = new Set<string>();
  for (const r of rows.results) {
    const e = (r.email ?? "").trim();
    if (e) out.add(e);
  }
  return out;
}

/** Called from /notes POST after the note lands. Silent on failure. */
export async function maybeAutoApplySummaryTotal(
  env: Env,
  projectId: number,
  userId: number,
  noteText: string,
): Promise<void> {
  try {
    const parsed = parseSalesReport(noteText);
    if (parsed.bills.length > 0) return;
    const summary = summaryTotalOf(parsed);
    if (!summary || summary.total_sen <= 0) return;

    const user = await loadUser(env, userId);
    if (!user) return;
    const attendeeEmails = await loadAttendeeEmails(env, projectId);
    if (!canSaveSalesReport(user, attendeeEmails)) return;

    const prior = await env.DB.prepare(
      `SELECT total_sales FROM project_finance WHERE project_id = ?`,
    )
      .bind(projectId)
      .first<{ total_sales: number | null }>();
    const priorRm = prior?.total_sales == null ? null : Number(prior.total_sales);
    const nextRm = summary.total_sen / 100;
    if (priorRm != null && Math.round(priorRm * 100) === Math.round(nextRm * 100)) return;

    await env.DB.prepare(
      `UPDATE project_finance SET total_sales = ?, updated_at = datetime('now') WHERE project_id = ?`,
    )
      .bind(nextRm, projectId)
      .run();

    const daysNote =
      summary.days_sen != null && summary.days_sen !== summary.total_sen
        ? ` (its days add up to ${fmtSen(summary.days_sen)})`
        : "";
    await logProjectActivity(
      env,
      projectId,
      "finance_edit",
      priorRm == null ? null : String(priorRm),
      String(nextRm),
      `Total Sales set from chat summary${daysNote}`,
      userId,
    );
  } catch (e) {
    console.error("[sales-report-auto-apply] failed", e);
  }
}
