import type { Env } from "../types";
import { postPersonalNotice } from "./personalNotice";
import { fmtDate } from "../scm/shared/format";

const FLAG_ENTERED = 1;
const FLAG_HALF = 2;
const FLAG_APPROACHING = 4;
const FLAG_BREACH = 8;

type Event = "stage_entered" | "half_time" | "approaching_breach" | "breach";

const EVENT_FLAG: Record<Event, number> = {
  stage_entered: FLAG_ENTERED,
  half_time: FLAG_HALF,
  approaching_breach: FLAG_APPROACHING,
  breach: FLAG_BREACH,
};

const EVENT_LABEL: Record<Event, string> = {
  stage_entered: "Stage entered",
  half_time: "Half-time reminder",
  approaching_breach: "Approaching breach",
  breach: "SLA breach",
};

/**
 * Who is copied on a service case they do not own (an alert on an unowned case,
 * the daily digest, an escalation): active, unmuted holders of
 * service_cases.manage. Every role named "IT Admin..." is left out (HC-0306):
 * they hold the permission to run the system, not to own cases.
 *
 * ONE definition, two shapes. The SLA alerts and the digest now reach people
 * in-app and need users.id; the escalation mail still needs the address. They
 * must never disagree about WHO a manager is, so the query lives here once and
 * loadAssrMailManagers is a projection of it.
 *
 * NOTE: assr_email_muted still applies. It was a mute on the MAIL; it is now a
 * mute on being copied at all. Keeping it honoured is the quieter direction,
 * which is the point of this change, and it is one column to revisit if a
 * manager says they stopped seeing cases they do not own.
 */
export type AssrManager = { id: number; email: string };

export async function loadAssrManagers(env: Env): Promise<AssrManager[]> {
  const managers = await env.DB.prepare(
    `SELECT DISTINCT u.id, u.email
       FROM users u
       JOIN roles r ON r.id = u.role_id
      WHERE u.status = 'active'
        AND u.email IS NOT NULL AND u.email != ''
        AND COALESCE(u.assr_email_muted, 0) = 0
        AND r.name NOT LIKE 'IT Admin%'
        AND r.permissions LIKE '%"service_cases.manage"%'`
  ).all<{ id: number; email: string }>();
  return (managers.results ?? []).map((m) => ({ id: Number(m.id), email: m.email }));
}

export async function loadAssrMailManagers(env: Env): Promise<string[]> {
  return (await loadAssrManagers(env)).map((m) => m.email);
}

/**
 * Runs the alert scanner. Wired on the 30-minute cron slot in
 * src/index.ts. Returns counts so the cron log shows progress.
 */
export async function runAssrAlerts(
  env: Env
): Promise<{ half: number; approaching: number; breach: number; cases_scanned: number }> {
  const rows = await env.DB.prepare(
    `SELECT h.id          AS history_id,
            h.assr_id     AS assr_id,
            h.stage       AS stage,
            h.entered_at  AS entered_at,
            h.target_days AS target_days,
            h.alerts_fired AS alerts_fired,
            c.assr_no     AS assr_no,
            c.customer_name AS customer_name,
            c.complaint_issue AS complaint_issue,
            c.assigned_to AS assigned_to,
            u.id          AS assignee_user_id,
            u.email       AS assignee_email,
            u.name        AS assignee_name
       FROM assr_stage_history h
       JOIN assr_cases c ON c.id = h.assr_id
       LEFT JOIN users u ON u.id = c.assigned_to AND u.status = 'active' AND COALESCE(u.assr_email_muted, 0) = 0
      WHERE h.exited_at IS NULL
        AND c.archived_at IS NULL
        AND h.target_days > 0`
  ).all<{
    history_id: number;
    assr_id: number;
    stage: string;
    entered_at: string;
    target_days: number;
    alerts_fired: number;
    assr_no: string;
    customer_name: string | null;
    complaint_issue: string | null;
    assigned_to: number | null;
    assignee_user_id: number | null;
    assignee_email: string | null;
    assignee_name: string | null;
  }>();

  const open = rows.results ?? [];
  if (open.length === 0) {
    return { half: 0, approaching: 0, breach: 0, cases_scanned: 0 };
  }

  const managers = await loadAssrManagers(env);

  const counts = { half: 0, approaching: 0, breach: 0, cases_scanned: open.length };
  const nowMs = Date.now();
  const notices: { userIds: number[]; event: Event; assrNo: string; line: string }[] = [];
  const fired: { row: (typeof open)[number]; mask: number; elapsedDays: number }[] = [];

  for (const r of open) {
    const enteredMs = new Date(r.entered_at.endsWith("Z") ? r.entered_at : r.entered_at + "Z").getTime();
    const elapsedDays = (nowMs - enteredMs) / (1000 * 60 * 60 * 24);
    if (!isFinite(elapsedDays) || elapsedDays < 0) continue;
    const elapsedPct = elapsedDays / r.target_days;

    const toFire: Event[] = [];
    if (elapsedPct >= 0.5 && !(r.alerts_fired & FLAG_HALF)) toFire.push("half_time");
    if (elapsedPct >= 0.8 && !(r.alerts_fired & FLAG_APPROACHING)) toFire.push("approaching_breach");
    if (elapsedPct >= 1.0 && !(r.alerts_fired & FLAG_BREACH)) toFire.push("breach");

    if (toFire.length === 0) continue;

    const acked = await env.DB.prepare(
      `SELECT event, MAX(snoozed_until) AS snoozed_until
         FROM assr_alert_acks
        WHERE assr_id = ? AND stage = ?
          AND snoozed_until IS NOT NULL AND snoozed_until > datetime('now')
        GROUP BY event`
    )
      .bind(r.assr_id, r.stage)
      .all<{ event: string; snoozed_until: string }>();
    const snoozedEvents = new Set((acked.results ?? []).map((a) => a.event));

    let firedMask = r.alerts_fired;
    for (const ev of toFire) {
      if (snoozedEvents.has(ev)) continue;
      const tellThese = new Set<number>();
      if (r.assignee_user_id) tellThese.add(Number(r.assignee_user_id));
      else if (ev === "approaching_breach" || ev === "breach") {
        for (const m of managers) tellThese.add(m.id);
      }
      if (tellThese.size > 0) {
        const pct = Math.round((elapsedDays / r.target_days) * 100);
        notices.push({
          userIds: [...tellThese],
          event: ev,
          assrNo: r.assr_no,
          line:
            `${r.assr_no}` +
            (r.customer_name ? ` (${r.customer_name})` : "") +
            ` — ${prettyStage(r.stage)}, ${elapsedDays.toFixed(1)} of ${r.target_days} day(s), ${pct}%` +
            (r.complaint_issue ? `. Issue: ${r.complaint_issue}` : "") +
            `.`,
        });
      }
      firedMask |= EVENT_FLAG[ev];
      counts[(ev === "half_time" ? "half" : ev === "approaching_breach" ? "approaching" : "breach") as keyof typeof counts]++;
    }

    if (firedMask !== r.alerts_fired) fired.push({ row: r, mask: firedMask, elapsedDays });
  }

  const oneNoticePerRecipientSetAndEvent = new Map<string, { userIds: number[]; event: Event; lines: string[]; assrNos: string[] }>();
  for (const n of notices) {
    const key = `${n.event}|${[...n.userIds].sort((a, b) => a - b).join(",")}`;
    const g = oneNoticePerRecipientSetAndEvent.get(key);
    if (g) {
      g.lines.push(n.line);
      g.assrNos.push(n.assrNo);
    } else {
      oneNoticePerRecipientSetAndEvent.set(key, { userIds: n.userIds, event: n.event, lines: [n.line], assrNos: [n.assrNo] });
    }
  }
  for (const g of oneNoticePerRecipientSetAndEvent.values()) {
    const many = g.lines.length > 1;
    await postPersonalNotice(env, {
      userIds: g.userIds,
      category: g.event === "breach" ? "WARNING" : "GENERAL",
      title: many
        ? `${EVENT_LABEL[g.event]} — ${g.lines.length} service cases`
        : `${g.assrNos[0]} — ${EVENT_LABEL[g.event]}`,
      body:
        `${EVENT_LABEL[g.event]} on ${many ? `${g.lines.length} service cases` : "a service case"}: ` +
        g.lines.join(" ") +
        ` Open Service Cases to act on ${many ? "them" : "it"}.`,
      source: "service_case_sla",
    });
  }
  for (const { row, mask, elapsedDays } of fired) {
    await env.DB.prepare(`UPDATE assr_stage_history SET alerts_fired = ? WHERE id = ?`)
      .bind(mask, row.history_id)
      .run();
    // Audit row — record only the actual SLA breach (owner 2026-07-21).
    if (mask & ~row.alerts_fired & FLAG_BREACH) {
      await env.DB.prepare(
        `INSERT INTO assr_activity (assr_id, action, from_value, to_value, note, user_id, category)
         VALUES (?, 'alert', ?, 'breach', ?, NULL, 'system')`
      )
        .bind(row.assr_id, row.stage, `${EVENT_LABEL.breach} — ${elapsedDays.toFixed(1)}/${row.target_days}d`)
        .run();
    }
  }

  return counts;
}

/**
 * Daily digest at 10:00 MYT, with a second run at 10:30 that posts only if the
 * day has no digest yet (PR 6851). ONE in-app notice for the whole
 * manager set, summarising every breached + approaching case. Cheap — single
 * query, single insert. It used to be one EMAIL per manager; measured on
 * production over the 30 days to 2026-12-25 the four ASSR purposes were 2,961
 * of 3,284 outbound mails (90%), and the two that matter — a password reset
 * and a member invite — were 11 of them. A report does not need the post.
 */
export async function runAssrDailyDigest(
  env: Env
): Promise<{ recipients: number; cases: number }> {
  const utcDay = new Date().toISOString().slice(0, 10);
  const digestOfToday = () =>
    env.DB.prepare(
      `SELECT id FROM announcements WHERE source = 'service_case_sla_digest' AND created_at >= ? LIMIT 1`
    )
      .bind(utcDay)
      .first<{ id: string }>();
  if (await digestOfToday()) return { recipients: 0, cases: 0 };

  const cases = await loadAssrAtRiskCases(env);
  if (cases.length === 0) return { recipients: 0, cases: 0 };

  const managers = await loadAssrManagers(env);

  if (managers.length === 0) return { recipients: 0, cases: cases.length };

  const worst = [...cases]
    .sort((a, b) => b.elapsed_days / b.target_days - a.elapsed_days / a.target_days)
    .slice(0, 5)
    .map(
      (c) =>
        `${c.assr_no} (${prettyStage(c.stage)}, ${c.elapsed_days.toFixed(1)}/${c.target_days}d)`,
    )
    .join("; ");
  const breached = cases.filter((c) => c.elapsed_days >= c.target_days).length;

  await postPersonalNotice(env, {
    userIds: managers.map((m) => m.id),
    category: breached > 0 ? "WARNING" : "GENERAL",
    title: `Daily service-case SLA digest ${fmtDate(utcDay)} — ${cases.length} case(s) at risk`,
    body:
      `${cases.length} open service case(s) are at 80% or more of their stage target` +
      (breached > 0 ? `, ${breached} of them already past it` : "") +
      `. Longest running: ${worst}. Open Service Cases for the full list.`,
    source: "service_case_sla_digest",
    expiresDays: 2,
  });
  if (!(await digestOfToday())) throw new Error("digest notice was not saved");
  return { recipients: managers.length, cases: cases.length };
}

/** Every open case at 80%+ of its stage target, breached ones included. Managers
 *  get these in the daily digest. */
export async function loadAssrAtRiskCases(env: Env): Promise<
  {
    id: number;
    assr_no: string;
    customer_name: string | null;
    stage: string;
    complaint_issue: string | null;
    entered_at: string;
    target_days: number;
    elapsed_days: number;
  }[]
> {
  const overdue = await env.DB.prepare(
    `SELECT c.id, c.assr_no, c.customer_name, c.stage, c.complaint_issue,
            h.entered_at, h.target_days,
            CAST((julianday('now') - julianday(h.entered_at)) AS REAL) AS elapsed_days
       FROM assr_stage_history h
       JOIN assr_cases c ON c.id = h.assr_id
      WHERE h.exited_at IS NULL
        AND c.archived_at IS NULL
        AND h.target_days > 0
        AND (julianday('now') - julianday(h.entered_at)) / h.target_days >= 0.8
      ORDER BY (julianday('now') - julianday(h.entered_at)) / h.target_days DESC`
  ).all<{
    id: number;
    assr_no: string;
    customer_name: string | null;
    stage: string;
    complaint_issue: string | null;
    entered_at: string;
    target_days: number;
    elapsed_days: number;
  }>();

  return overdue.results ?? [];
}


function prettyStage(stage: string): string {
  return stage
    .split("_")
    .map((s) => s[0]?.toUpperCase() + s.slice(1))
    .join(" ");
}
