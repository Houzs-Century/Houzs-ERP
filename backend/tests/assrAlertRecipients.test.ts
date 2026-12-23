import { env } from "cloudflare:test";
import { describe, expect, test, beforeEach } from "vitest";
import { loadAssrAtRiskCases, runAssrAlerts } from "../src/services/assrAlerts";


const ROLE_ID = 9100;
const PLAIN_ROLE_ID = 9103;
const ASSIGNEE_ID = 9101;
const MANAGER_ID = 9102;
const ASSIGNEE_EMAIL = "alert-assignee@example.com";
const MANAGER_EMAIL = "alert-manager@example.com";

const HALF_AND_APPROACHING = 2 | 4;

async function seedCase(opts: {
  id: number;
  assignedTo: number | null;
  elapsedHours: number;
  targetDays: number;
  alertsFired: number;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO assr_cases (id, assr_no, doc_no, stage, assigned_to) VALUES (?, ?, ?, 'pending_review', ?)`
  )
    .bind(opts.id, `ASSR/ALERT-${opts.id}`, `SO-ALERT-${opts.id}`, opts.assignedTo)
    .run();
  await env.DB.prepare(
    `INSERT INTO assr_stage_history (assr_id, stage, entered_at, target_days, alerts_fired)
     VALUES (?, 'pending_review', datetime('now', ?), ?, ?)`
  )
    .bind(opts.id, `-${opts.elapsedHours} hours`, opts.targetDays, opts.alertsFired)
    .run();
}

async function recipientsOf(purpose: string, refId: number): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT DISTINCT to_addr FROM email_log WHERE purpose = ? AND ref_id = ? ORDER BY to_addr`
  )
    .bind(purpose, refId)
    .all<{ to_addr: string }>();
  return (rows.results ?? []).map((r) => r.to_addr);
}

beforeEach(async () => {
  await env.DB.exec(`DELETE FROM email_log`);
  await env.DB.exec(`DELETE FROM assr_activity`);
  await env.DB.exec(`DELETE FROM assr_stage_history`);
  await env.DB.exec(`DELETE FROM assr_cases`);
  await env.DB.prepare(
    `INSERT OR REPLACE INTO roles (id, name, permissions) VALUES (?, 'alert-recipient-role', '["service_cases.manage"]')`
  )
    .bind(ROLE_ID)
    .run();
  await env.DB.prepare(
    `INSERT OR REPLACE INTO roles (id, name, permissions) VALUES (?, 'alert-plain-role', '[]')`
  )
    .bind(PLAIN_ROLE_ID)
    .run();
  await env.DB.prepare(
    `INSERT OR REPLACE INTO users (id, email, role_id, status) VALUES (?, ?, ?, 'active')`
  )
    .bind(ASSIGNEE_ID, ASSIGNEE_EMAIL, PLAIN_ROLE_ID)
    .run();
  await env.DB.prepare(
    `INSERT OR REPLACE INTO users (id, email, role_id, status) VALUES (?, ?, ?, 'active')`
  )
    .bind(MANAGER_ID, MANAGER_EMAIL, ROLE_ID)
    .run();
});

describe("SLA alert recipients", () => {
  test("a breach goes to the assignee only, not to the managers", async () => {
    await seedCase({ id: 1, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrAlerts(env);
    expect(await recipientsOf("assr_alert_breach", 1)).toEqual([ASSIGNEE_EMAIL]);
  });

  test("an approaching-breach goes to the assignee only, not to the managers", async () => {
    await seedCase({ id: 2, assignedTo: ASSIGNEE_ID, elapsedHours: 20, targetDays: 1, alertsFired: 2 });
    await runAssrAlerts(env);
    expect(await recipientsOf("assr_alert_approaching_breach", 2)).toEqual([ASSIGNEE_EMAIL]);
  });

  test("an unassigned breach still reaches the managers, so nobody misses it", async () => {
    await seedCase({ id: 3, assignedTo: null, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrAlerts(env);
    expect(await recipientsOf("assr_alert_breach", 3)).toEqual([MANAGER_EMAIL]);
  });

  test("a breach on a disabled assignee's case falls back to the managers", async () => {
    await env.DB.prepare(`UPDATE users SET status = 'disabled' WHERE id = ?`).bind(ASSIGNEE_ID).run();
    await seedCase({ id: 5, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrAlerts(env);
    expect(await recipientsOf("assr_alert_breach", 5)).toEqual([MANAGER_EMAIL]);
  });

  test("a breach on a muted assignee's case falls back to the managers", async () => {
    await env.DB.prepare(`UPDATE users SET assr_email_muted = 1 WHERE id = ?`).bind(ASSIGNEE_ID).run();
    await seedCase({ id: 6, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrAlerts(env);
    expect(await recipientsOf("assr_alert_breach", 6)).toEqual([MANAGER_EMAIL]);
  });

  test("loadAssrAtRiskCases (the digest query) lists a breached case, so managers still see it", async () => {
    await seedCase({ id: 4, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    const cases = await loadAssrAtRiskCases(env);
    expect(cases.map((c) => c.assr_no)).toEqual(["ASSR/ALERT-4"]);
    expect(cases[0].elapsed_days / cases[0].target_days).toBeGreaterThanOrEqual(1);
  });
});
