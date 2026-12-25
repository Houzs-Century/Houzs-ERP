import type { Env } from "../types";
import { fmtDate } from "../scm/shared/format";
import { assrStageLabel } from "../scm/shared/assr-stage-labels";
import { postPersonalNotice } from "./personalNotice";
import { uplineChainSteps } from "./orgScope";
import { assrOpenStageSql } from "./assrStages";
import { loadAssrManagers } from "./assrAlerts";

/**
 * SLA escalation sweep. Marks open cases as "escalated" once they've
 * been past their deadline for more than 24 hours. Three guards:
 *   - only stamps cases that don't already have escalated_at set
 *   - skips CLOSED cases — BOTH terminal stages, via assrOpenStageSql. This used
 *     to be a hand-written predicate naming only `completed`, which let every
 *     VOIDED case keep escalating about a case somebody had closed precisely so
 *     it would stop demanding attention. (The literal is not quoted here on
 *     purpose — `tests/assrOpenStageNoHandCopies.test.ts` bans it from this file.)
 *   - skips ARCHIVED cases. Archiving is the other way a case leaves the
 *     workload.
 * Logs each escalation to assr_activity so the timeline shows it.
 *
 * The assignee and the assignee's direct manager get an in-app notice; a case
 * with no active assignee goes to loadAssrManagers. Same mute rule as
 * runAssrAlerts, one notice per set of people per run.
 *
 * Called daily by the cron scheduler (see src/index.ts).
 */
export async function runSlaEscalation(env: Env): Promise<{ escalated: number }> {
  const candidates = await env.DB.prepare(
    `SELECT c.id, c.assr_no, c.deadline_at, c.customer_name, c.stage,
            u.id AS assignee_user_id
       FROM assr_cases c
       LEFT JOIN users u ON u.id = c.assigned_to AND u.status = 'active' AND COALESCE(u.assr_email_muted, 0) = 0
      WHERE ${assrOpenStageSql("c")}
        AND c.archived_at IS NULL
        AND c.deadline_at IS NOT NULL
        AND c.escalated_at IS NULL
        AND julianday('now') - julianday(c.deadline_at) >= 1`
  ).all<{
    id: number;
    assr_no: string;
    deadline_at: string;
    customer_name: string | null;
    stage: string;
    assignee_user_id: number | null;
  }>();

  const rows = candidates.results ?? [];
  if (rows.length === 0) return { escalated: 0 };

  const now = new Date().toISOString();
  await tellOverdue(env, rows, now);

  for (const row of rows) {
    await env.DB.prepare(
      `UPDATE assr_cases SET escalated_at = ?, updated_at = datetime('now') WHERE id = ?`
    )
      .bind(now, row.id)
      .run();

    await env.DB.prepare(
      `INSERT INTO assr_activity (assr_id, action, from_value, to_value, note, user_id)
       VALUES (?, 'escalated', NULL, ?, ?, NULL)`
    )
      .bind(row.id, row.deadline_at, `SLA breached >24h — case auto-escalated`)
      .run();
  }

  return { escalated: rows.length };
}

async function tellOverdue(
  env: Env,
  rows: { assr_no: string; deadline_at: string; customer_name: string | null; stage: string; assignee_user_id: number | null }[],
  now: string,
): Promise<void> {
  const managers = (await loadAssrManagers(env)).map((m) => m.id);
  const directManagerOf = new Map<number, number | null>();
  const groups = new Map<string, { userIds: number[]; cases: string[]; lines: string[] }>();

  for (const row of rows) {
    let userIds = managers;
    if (row.assignee_user_id) {
      const assignee = Number(row.assignee_user_id);
      if (!directManagerOf.has(assignee)) directManagerOf.set(assignee, await activeDirectManager(env, assignee));
      const manager = directManagerOf.get(assignee);
      userIds = manager ? [assignee, manager] : [assignee];
    }
    if (userIds.length === 0) continue;
    const key = [...userIds].sort((a, b) => a - b).join(",");
    const group = groups.get(key) ?? { userIds, cases: [], lines: [] };
    group.cases.push(row.assr_no);
    group.lines.push(
      `${row.assr_no}${row.customer_name ? ` (${row.customer_name})` : ""}, ${assrStageLabel(row.stage)}, was due ${fmtDate(row.deadline_at)}.`,
    );
    groups.set(key, group);
  }

  for (const g of groups.values()) {
    const many = g.cases.length > 1;
    await postPersonalNotice(env, {
      userIds: g.userIds,
      category: "WARNING",
      title: many
        ? `${g.cases.length} service cases are more than 24 hours overdue, ${fmtDate(now)}`
        : `${g.cases[0]} is more than 24 hours overdue`,
      body: `${g.lines.join(" ")} Open Service Cases in the menu to act on ${many ? "them" : "it"}.`,
      source: "service_case_sla",
    });
  }
}

/** The one person above the assignee, if that account is active and has not muted service-case alerts. */
async function activeDirectManager(env: Env, userId: number): Promise<number | null> {
  const [step] = await uplineChainSteps(env, userId, 1);
  if (!step) return null;
  const row = await env.DB.prepare(
    `SELECT id FROM users WHERE id = ? AND status = 'active' AND COALESCE(assr_email_muted, 0) = 0`
  )
    .bind(step.userId)
    .first<{ id: number }>();
  return row ? Number(row.id) : null;
}
