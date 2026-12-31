import type { AuthUser } from "../../services/auth";
import { financeHiddenForUser } from "../../services/pmsAccess";
import type { Env } from "../../types";
import { canSaveSalesReport, eventPeopleEmailsSql, isSalesReportNote } from "./sales-report-bills";

const MONEY_ACTIONS = [
  "payment_status",
  "finance_edit",
  "finance_line_add",
  "finance_line_edit",
  "finance_line_remove",
  "sales_report_add",
];

export function hiddenActivityActions(user: AuthUser): string[] {
  return financeHiddenForUser(user) ? MONEY_ACTIONS : [];
}

type ActivityEntry = { action: string; note: string | null };

const isReportEntry = (entry: ActivityEntry) =>
  entry.action === "sales_report_voided" || (entry.action === "note" && isSalesReportNote(entry.note));

export async function visibleProjectActivity<T extends ActivityEntry>(
  env: Env,
  user: AuthUser,
  entries: T[],
  projectIdOf: (entry: T) => number,
): Promise<T[]> {
  const hidden = new Set(hiddenActivityActions(user));
  const shown = entries.filter((entry) => !hidden.has(entry.action));
  if (canSaveSalesReport(user, null)) return shown;
  const projectIds = [...new Set(shown.filter(isReportEntry).map(projectIdOf))];
  if (projectIds.length === 0) return shown;
  const people = await env.DB.prepare(eventPeopleEmailsSql(`p.id IN (${projectIds.map(() => "?").join(",")})`))
    .bind(...projectIds, ...projectIds)
    .all<{ project_id: number; email: string | null }>();
  const readable = new Set(
    projectIds.filter((projectId) => {
      const emails = people.results.filter((row) => Number(row.project_id) === projectId).map((row) => row.email ?? "");
      return canSaveSalesReport(user, new Set(emails));
    }),
  );
  return shown.filter((entry) => !isReportEntry(entry) || readable.has(projectIdOf(entry)));
}
