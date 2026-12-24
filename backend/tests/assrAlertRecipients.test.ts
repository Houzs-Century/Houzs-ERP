import { env } from "cloudflare:test";
import { describe, expect, test, beforeEach, vi } from "vitest";
import { loadAssrAtRiskCases, loadAssrMailManagers, runAssrAlerts, runAssrDailyDigest } from "../src/services/assrAlerts";
import { runSlaEscalation } from "../src/services/assrEscalation";


const ROLE_ID = 9100;
const PLAIN_ROLE_ID = 9103;
const ASSIGNEE_ID = 9101;
const MANAGER_ID = 9102;
const ASSIGNEE_EMAIL = "alert-assignee@example.com";
const MANAGER_EMAIL = "alert-manager@example.com";
const IT_ADMIN_ID = 9104;
const IT_ADMIN_EMAIL = "alert-it-admin@example.com";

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
  await env.DB.exec(`INSERT OR IGNORE INTO roles (name, permissions) VALUES ('IT Admin', '[]')`);
  await env.DB.exec(`UPDATE roles SET permissions = '["*","service_cases.manage"]' WHERE name = 'IT Admin'`);
  await env.DB.prepare(
    `INSERT OR REPLACE INTO users (id, email, role_id, status)
     VALUES (?, ?, (SELECT id FROM roles WHERE name = 'IT Admin'), 'active')`
  )
    .bind(IT_ADMIN_ID, IT_ADMIN_EMAIL)
    .run();
});

function dbFailingOn(sql: string): D1Database {
  return new Proxy(env.DB, {
    get(db, key) {
      if (key !== "prepare") return Reflect.get(db, key);
      return (query: string) => {
        if (query.includes(sql)) throw new Error("db down");
        return db.prepare(query);
      };
    },
  });
}

async function subjectsTo(purpose: string, to: string): Promise<string[]> {
  const rows = await env.DB.prepare(`SELECT subject FROM email_log WHERE purpose = ? AND to_addr = ?`)
    .bind(purpose, to)
    .all<{ subject: string }>();
  return (rows.results ?? []).map((r) => r.subject);
}

async function recipientsOfPurpose(purpose: string): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT DISTINCT to_addr FROM email_log WHERE purpose = ? ORDER BY to_addr`
  )
    .bind(purpose)
    .all<{ to_addr: string }>();
  return (rows.results ?? []).map((r) => r.to_addr);
}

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

  test("the daily digest goes to the managers, not to IT Admin", async () => {
    await seedCase({ id: 7, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrDailyDigest(env);
    expect(await recipientsOfPurpose("assr_daily_digest")).toEqual([MANAGER_EMAIL]);
  });

  test("an escalation goes to the assignee and the managers, not to IT Admin", async () => {
    await seedCase({ id: 8, assignedTo: ASSIGNEE_ID, elapsedHours: 80, targetDays: 1, alertsFired: 15 });
    await env.DB.exec(`UPDATE assr_cases SET deadline_at = datetime('now', '-2 days') WHERE id = 8`);
    await runSlaEscalation(env);
    expect(await recipientsOf("assr_sla_escalation", 8)).toEqual([ASSIGNEE_EMAIL, MANAGER_EMAIL]);
  });

  test("the other IT Admin roles are left out too", async () => {
    const roles = ["IT Admin (Agreement Approver)", "IT Admin (with approval)"];
    for (const [i, role] of roles.entries()) {
      await env.DB.prepare(`INSERT OR IGNORE INTO roles (name, permissions) VALUES (?, '["service_cases.manage"]')`)
        .bind(role)
        .run();
      await env.DB.prepare(
        `INSERT OR REPLACE INTO users (id, email, role_id, status)
         VALUES (?, ?, (SELECT id FROM roles WHERE name = ?), 'active')`
      )
        .bind(9110 + i, `alert-it-admin-${i}@example.com`, role)
        .run();
    }
    const managers = await loadAssrMailManagers(env);
    expect(managers).toContain(MANAGER_EMAIL);
    expect(managers.filter((email) => email.startsWith("alert-it-admin"))).toEqual([]);
  });

  test("an IT Admin who owns the case still gets its breach", async () => {
    await seedCase({ id: 9, assignedTo: IT_ADMIN_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrAlerts(env);
    expect(await recipientsOf("assr_alert_breach", 9)).toEqual([IT_ADMIN_EMAIL]);
  });

  test("three breaches in one run reach a manager as one mail", async () => {
    for (const id of [21, 22, 23]) {
      await seedCase({ id, assignedTo: null, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    }
    await runAssrAlerts(env);
    const subjects = await subjectsTo("assr_alert_breach", MANAGER_EMAIL);
    expect(subjects).toHaveLength(1);
    expect(subjects[0]).toContain("3 cases");
  });

  test("two escalations in one run reach each person as one mail", async () => {
    for (const id of [31, 32]) {
      await seedCase({ id, assignedTo: ASSIGNEE_ID, elapsedHours: 80, targetDays: 1, alertsFired: 15 });
    }
    await env.DB.exec(`UPDATE assr_cases SET deadline_at = datetime('now', '-2 days') WHERE id IN (31, 32)`);
    await runSlaEscalation(env);
    expect(await subjectsTo("assr_sla_escalation", ASSIGNEE_EMAIL)).toHaveLength(1);
    expect(await subjectsTo("assr_sla_escalation", MANAGER_EMAIL)).toHaveLength(1);
  });

  test("three breaches become one outbox row that names every case", async () => {
    await env.DB.exec(`DELETE FROM email_outbox`);
    const resend = vi.fn(async () => Response.json({ id: "stub" }));
    vi.stubGlobal("fetch", resend);
    try {
      for (const id of [41, 42, 43]) {
        await seedCase({ id, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
      }
      await runAssrAlerts({ ...env, RESEND_API_KEY: "stub" });
    } finally {
      vi.unstubAllGlobals();
    }
    const rows = await env.DB.prepare(`SELECT to_address, body_html FROM email_outbox`)
      .all<{ to_address: string; body_html: string }>();
    expect(rows.results).toHaveLength(1);
    expect(resend).toHaveBeenCalledTimes(1);
    for (const id of [41, 42, 43]) expect(rows.results[0]?.body_html).toContain(`ASSR/ALERT-${id}`);
  });

  test("an escalation run that dies while saving has already sent its mail", async () => {
    await seedCase({ id: 51, assignedTo: ASSIGNEE_ID, elapsedHours: 80, targetDays: 1, alertsFired: 15 });
    await env.DB.exec(`UPDATE assr_cases SET deadline_at = datetime('now', '-2 days') WHERE id = 51`);
    await expect(runSlaEscalation({ ...env, DB: dbFailingOn("UPDATE assr_cases") })).rejects.toThrow("db down");
    expect(await subjectsTo("assr_sla_escalation", ASSIGNEE_EMAIL)).toHaveLength(1);
  });

  test("an alert run that dies while saving its flags leaves no breach in the case history", async () => {
    await seedCase({ id: 61, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await expect(runAssrAlerts({ ...env, DB: dbFailingOn("UPDATE assr_stage_history") })).rejects.toThrow("db down");
    const rows = await env.DB.prepare(`SELECT id FROM assr_activity WHERE assr_id = 61`).all();
    expect(rows.results).toHaveLength(0);
  });
});
