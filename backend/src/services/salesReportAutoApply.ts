// When a chat note posts a sales-report SUMMARY (a message that ends in "Total
// - RM...", carrying day lines, no bills on its own), put that Total figure
// into project_finance.total_sales right away — no Set-Total button to click.
//
// Owner 2026-11-30 ("melvin update dlm chat box ... why project didnt detect
// new amount"): Melvin (Sales Executive / role Sales Person) reposted the SPCC
// Homelove summary with a corrected Total of RM207,258. The parser read it,
// the chat showed the "Set Total Sales = RM 207,258" button, but the project's
// Total Sales stayed on RM 203,758 — because the button's click path is gated
// on canWriteProjectFinance (project_finance_viewer), and a Sales Person does
// not hold that. The POSTING gate (canSaveSalesReport) already admits Sales
// Person for the chat; so an admitted author's summary is treated as the
// truth here, and the figure updates on write.
//
// Only fires when:
//   * the author is admitted by canSaveSalesReport for THIS event (Owner,
//     Ummu / Wei Siang / Loo, Sales Director, Sales Person, Finance Manager,
//     or a per-event Sales Attendee), AND
//   * the note parses as a SUMMARY (no bills, a positive Total line).
// A message with bills does NOT reach here — that path is served by
// collectReport's all-in-one branch (PR #5988), which the chat read already
// honours. A note by a non-admitted author also does not reach here, so a
// storekeeper chatting a number cannot move the event's figures.
import type { Env } from "../types";
import { parseSalesReport, summaryTotalOf } from "../scm/shared/sales-report-parse";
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
  for (const r of rows.results ?? []) {
    const e = (r.email ?? "").trim();
    if (e) out.add(e);
  }
  return out;
}

/**
 * Called from the /notes POST handler, non-blocking on failure: a note always
 * posts; the auto-apply is a best-effort follow-up. If the parse is not a
 * summary, or the author is not admitted, or no project row is reachable, this
 * silently does nothing — the chat still shows the Set-Total button for an
 * admitted viewer, so the figure is never stuck.
 */
export async function maybeAutoApplySummaryTotal(
  env: Env,
  projectId: number,
  userId: number,
  noteText: string,
): Promise<void> {
  try {
    const parsed = parseSalesReport(noteText);
    /* Bills posts are served by the all-in-one branch of collectReport; the
       chat read reflects them without us touching project_finance here. Only
       a summary-only post is the figure we move on write. */
    if (parsed.bills.length > 0) return;
    const summary = summaryTotalOf(parsed);
    if (!summary || summary.total_sen <= 0) return;

    const user = await loadUser(env, userId);
    if (!user) return;
    const attendeeEmails = await loadAttendeeEmails(env, projectId);
    if (!canSaveSalesReport(user, attendeeEmails)) return;

    /* total_sales lives in RM (double precision), not sen — divide before
       writing. Record the prior value so the activity row can say what moved,
       same shape as a Finance Edit on this field. */
    const prior = await env.DB.prepare(
      `SELECT total_sales FROM project_finance WHERE project_id = ?`,
    )
      .bind(projectId)
      .first<{ total_sales: number | null }>();
    const priorRm = prior?.total_sales == null ? null : Number(prior.total_sales);
    const nextRm = summary.total_sen / 100;
    if (priorRm != null && Math.round(priorRm * 100) === Math.round(nextRm * 100)) {
      /* Same figure — no write, no activity row. A post of the same summary
         (e.g. re-paste for typo fix) should not leave a noise row saying
         "finance updated" with no change. */
      return;
    }

    await env.DB.prepare(
      `UPDATE project_finance SET total_sales = ?, updated_at = datetime('now') WHERE project_id = ?`,
    )
      .bind(nextRm, projectId)
      .run();

    const daysNote =
      summary.days_sen != null && summary.days_sen !== summary.total_sen
        ? ` (its days add up to RM ${(summary.days_sen / 100).toFixed(2)})`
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
    /* Silent: the note posted, which was the user's request. The chat still
       carries the Set-Total button for a viewer who holds the finance write,
       and the next poll re-reads the same figure — no user-visible failure. */
    console.error("[sales-report-auto-apply] failed", e);
  }
}
