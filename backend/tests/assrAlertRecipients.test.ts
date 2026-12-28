import { env } from "cloudflare:test";
import { describe, expect, test, beforeEach, vi } from "vitest";
import { loadAssrAtRiskCases, loadAssrManagers, runAssrAlerts, runAssrDailyDigest } from "../src/services/assrAlerts";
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

const BOSS_ID = 9105;
const BOSS_BOSS_ID = 9106;

/** assignee -> direct manager -> their manager. */
async function seedChain(): Promise<void> {
  for (const [id, email] of [[BOSS_BOSS_ID, "alert-boss-boss@example.com"], [BOSS_ID, "alert-boss@example.com"]] as const) {
    await env.DB.prepare(`INSERT OR REPLACE INTO users (id, email, role_id, status) VALUES (?, ?, ?, 'active')`)
      .bind(id, email, PLAIN_ROLE_ID)
      .run();
  }
  await env.DB.prepare(`UPDATE users SET manager_id = ? WHERE id = ?`).bind(BOSS_BOSS_ID, BOSS_ID).run();
  await env.DB.prepare(`UPDATE users SET manager_id = ? WHERE id = ?`).bind(BOSS_ID, ASSIGNEE_ID).run();
}

/** An email_log row is written for every sendEmail call, even a skipped one, so zero rows means it was never called. */
async function mailsWritten(): Promise<number> {
  const a = await env.DB.prepare(`SELECT COUNT(*) AS n FROM email_log`).first<{ n: number }>();
  const b = await env.DB.prepare(`SELECT COUNT(*) AS n FROM email_outbox`).first<{ n: number }>();
  return Number(a?.n) + Number(b?.n);
}

async function escalationTargets(): Promise<number[]> {
  return noticeTargets(`source LIKE 'service_case_sla::%'`);
}

beforeEach(async () => {
  await env.DB.exec(`DELETE FROM email_log`);
  // The announcements table lives only in the Postgres tree (mig 0058 / 0071),
  // so the D1 test database needs it declared here, same shape and same reason
  // as tests/mailDelivery.test.ts:14.
  await env.DB.exec(
    `CREATE TABLE IF NOT EXISTS announcements (id TEXT PRIMARY KEY, title TEXT, body TEXT, is_active INTEGER, expires_at TEXT, created_by INTEGER, created_at TEXT, translations TEXT, attachments TEXT, target_type TEXT, target_dept_ids TEXT, target_position_ids TEXT, target_user_ids TEXT, category TEXT, source TEXT)`
  );
  await env.DB.exec(`CREATE TABLE IF NOT EXISTS announcement_acks (announcement_id TEXT, user_id INTEGER)`);
  await env.DB.exec(`DELETE FROM announcements WHERE source LIKE 'service_case_sla%'`);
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

/**
 * Who an SLA notice reached, as users.id, read back out of the announcements
 * row. The SLA alerts and the digest stopped being email on 2026-12-25 (they
 * were 90% of every mail this system sent); WHO they reach did not change, and
 * these helpers are how that is held to.
 */
async function noticeTargets(where: string, ...binds: string[]): Promise<number[]> {
  const rows = await env.DB.prepare(
    `SELECT target_user_ids FROM announcements WHERE ${where} ORDER BY id`
  )
    .bind(...binds)
    .all<{ target_user_ids: string }>();
  const ids = new Set<number>();
  for (const r of rows.results ?? []) {
    for (const id of JSON.parse(r.target_user_ids || "[]") as unknown[]) ids.add(Number(id));
  }
  return [...ids].sort((a, b) => a - b);
}

/** One case's alert, found by its number and the event's label in the title. */
async function alertTargets(assrNo: string, label: string): Promise<number[]> {
  return noticeTargets(
    `source LIKE 'service_case_sla::%' AND title LIKE ? AND title LIKE ?`,
    `%${assrNo} %`,
    `%${label}%`,
  );
}

async function alertTitles(label: string): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT title FROM announcements WHERE source LIKE 'service_case_sla::%' AND title LIKE ?`
  )
    .bind(`%${label}%`)
    .all<{ title: string }>();
  return (rows.results ?? []).map((r) => r.title);
}

async function digestCount(): Promise<number> {
  const rows = await env.DB.prepare(`SELECT id FROM announcements WHERE source = 'service_case_sla_digest'`).all();
  return (rows.results ?? []).length;
}

describe("SLA alert recipients", () => {
  test("a breach goes to the assignee only, not to the managers", async () => {
    await seedCase({ id: 1, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrAlerts(env);
    expect(await alertTargets("ASSR/ALERT-1", "SLA breach")).toEqual([ASSIGNEE_ID]);
  });

  test("an approaching-breach goes to the assignee only, not to the managers", async () => {
    await seedCase({ id: 2, assignedTo: ASSIGNEE_ID, elapsedHours: 20, targetDays: 1, alertsFired: 2 });
    await runAssrAlerts(env);
    expect(await alertTargets("ASSR/ALERT-2", "Approaching breach")).toEqual([ASSIGNEE_ID]);
  });

  test("an unassigned breach still reaches the managers, so nobody misses it", async () => {
    await seedCase({ id: 3, assignedTo: null, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrAlerts(env);
    expect(await alertTargets("ASSR/ALERT-3", "SLA breach")).toEqual([MANAGER_ID]);
  });

  test("a breach on a disabled assignee's case falls back to the managers", async () => {
    await env.DB.prepare(`UPDATE users SET status = 'disabled' WHERE id = ?`).bind(ASSIGNEE_ID).run();
    await seedCase({ id: 5, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrAlerts(env);
    expect(await alertTargets("ASSR/ALERT-5", "SLA breach")).toEqual([MANAGER_ID]);
  });

  test("a breach on a muted assignee's case falls back to the managers", async () => {
    await env.DB.prepare(`UPDATE users SET assr_email_muted = 1 WHERE id = ?`).bind(ASSIGNEE_ID).run();
    await seedCase({ id: 6, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrAlerts(env);
    expect(await alertTargets("ASSR/ALERT-6", "SLA breach")).toEqual([MANAGER_ID]);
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
    expect(await noticeTargets(`source = 'service_case_sla_digest'`)).toEqual([MANAGER_ID]);
  });

  test("a second digest run on the same day posts nothing, even after the case count changed", async () => {
    await seedCase({ id: 71, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrDailyDigest(env);
    await seedCase({ id: 72, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrDailyDigest(env);
    expect(await digestCount()).toBe(1);
  });

  test("today's digest is posted when yesterday's unread one had the same case count", async () => {
    await seedCase({ id: 73, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 24 * 60 * 60 * 1000 });
    try {
      await runAssrDailyDigest(env);
    } finally {
      vi.useRealTimers();
    }
    await runAssrDailyDigest(env);
    expect(await digestCount()).toBe(2);
  });

  test("a digest that could not be saved fails its run, and the next run posts it", async () => {
    await seedCase({ id: 74, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await expect(runAssrDailyDigest({ ...env, DB: dbFailingOn("INSERT INTO announcements") })).rejects.toThrow("digest notice was not saved");
    await runAssrDailyDigest(env);
    expect(await digestCount()).toBe(1);
  });

  test("an escalation tells the assignee and their direct manager, nobody above or beside, and sends no mail", async () => {
    await seedChain();
    await seedCase({ id: 8, assignedTo: ASSIGNEE_ID, elapsedHours: 80, targetDays: 1, alertsFired: 15 });
    await env.DB.exec(`UPDATE assr_cases SET deadline_at = datetime('now', '-2 days') WHERE id = 8`);
    await runSlaEscalation({ ...env, RESEND_API_KEY: "stub" });
    expect(await escalationTargets()).toEqual([ASSIGNEE_ID, BOSS_ID]);
    expect(await mailsWritten()).toBe(0);
  });

  test("a case with no active assignee escalates to the service-case managers", async () => {
    await seedCase({ id: 81, assignedTo: null, elapsedHours: 80, targetDays: 1, alertsFired: 15 });
    await env.DB.exec(`UPDATE assr_cases SET deadline_at = datetime('now', '-2 days') WHERE id = 81`);
    await runSlaEscalation(env);
    expect(await escalationTargets()).toEqual([MANAGER_ID]);
  });

  test("a muted direct manager is not told, and a muted assignee hands the case to the managers", async () => {
    await seedChain();
    await env.DB.prepare(`UPDATE users SET assr_email_muted = 1 WHERE id = ?`).bind(BOSS_ID).run();
    await seedCase({ id: 82, assignedTo: ASSIGNEE_ID, elapsedHours: 80, targetDays: 1, alertsFired: 15 });
    await env.DB.exec(`UPDATE assr_cases SET deadline_at = datetime('now', '-2 days') WHERE id = 82`);
    await runSlaEscalation(env);
    expect(await escalationTargets()).toEqual([ASSIGNEE_ID]);

    await env.DB.exec(`DELETE FROM announcements WHERE source LIKE 'service_case_sla::%'`);
    await env.DB.prepare(`UPDATE users SET assr_email_muted = 1 WHERE id = ?`).bind(ASSIGNEE_ID).run();
    await env.DB.exec(`UPDATE assr_cases SET escalated_at = NULL WHERE id = 82`);
    await runSlaEscalation(env);
    expect(await escalationTargets()).toEqual([MANAGER_ID]);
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
    const managers = (await loadAssrManagers(env)).map((m) => m.id);
    expect(managers).toContain(MANAGER_ID);
    expect(managers.filter((id) => [IT_ADMIN_ID, 9110, 9111].includes(id))).toEqual([]);
  });

  test("an IT Admin who owns the case still gets its breach", async () => {
    await seedCase({ id: 9, assignedTo: IT_ADMIN_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await runAssrAlerts(env);
    expect(await alertTargets("ASSR/ALERT-9", "SLA breach")).toEqual([IT_ADMIN_ID]);
  });

  test("three breaches in one run reach a manager as ONE notice, not three", async () => {
    for (const id of [21, 22, 23]) {
      await seedCase({ id, assignedTo: null, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    }
    await runAssrAlerts(env);
    const titles = await alertTitles("SLA breach");
    expect(titles).toHaveLength(1);
    expect(titles[0]).toContain("3 service cases");
    expect(await noticeTargets(`source LIKE 'service_case_sla::%'`)).toEqual([MANAGER_ID]);
    const body = await env.DB.prepare(
      `SELECT body FROM announcements WHERE source LIKE 'service_case_sla::%'`
    ).all<{ body: string }>();
    for (const id of [21, 22, 23]) expect(body.results?.[0]?.body).toContain(`ASSR/ALERT-${id}`);
  });

  test("two escalations in one run are one notice naming both cases", async () => {
    for (const id of [31, 32]) {
      await seedCase({ id, assignedTo: ASSIGNEE_ID, elapsedHours: 80, targetDays: 1, alertsFired: 15 });
    }
    await env.DB.exec(`UPDATE assr_cases SET deadline_at = datetime('now', '-2 days') WHERE id IN (31, 32)`);
    await runSlaEscalation(env);
    const rows = await env.DB.prepare(`SELECT title, body FROM announcements WHERE source LIKE 'service_case_sla::%'`)
      .all<{ title: string; body: string }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results![0].title).toContain("2 service cases");
    expect(rows.results![0].body).toContain("ASSR/ALERT-31");
    expect(rows.results![0].body).toContain("ASSR/ALERT-32");
  });

  test("an alert run and a digest run send NO email at all", async () => {
    // The point of the change. Measured on production over the 30 days to
    // 2026-12-25: the four ASSR purposes were 2,961 of 3,284 outbound mails,
    // against 8 password resets and 3 member invites. This asserts the quota
    // stays spent on the mail a person is actually waiting for.
    await env.DB.exec(`DELETE FROM email_outbox`);
    const resend = vi.fn(async () => Response.json({ id: "stub" }));
    vi.stubGlobal("fetch", resend);
    try {
      for (const id of [41, 42, 43]) {
        await seedCase({ id, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
      }
      await runAssrAlerts({ ...env, RESEND_API_KEY: "stub" });
      await runAssrDailyDigest({ ...env, RESEND_API_KEY: "stub" });
    } finally {
      vi.unstubAllGlobals();
    }
    const rows = await env.DB.prepare(`SELECT id FROM email_outbox`).all();
    expect(rows.results).toHaveLength(0);
    expect(resend).not.toHaveBeenCalled();
    // ...and the people were still told, in the app.
    expect(await noticeTargets(`source LIKE 'service_case_sla%'`)).toContain(ASSIGNEE_ID);
  });

  test("an escalation run that dies while saving has already told the people", async () => {
    await seedCase({ id: 51, assignedTo: ASSIGNEE_ID, elapsedHours: 80, targetDays: 1, alertsFired: 15 });
    await env.DB.exec(`UPDATE assr_cases SET deadline_at = datetime('now', '-2 days') WHERE id = 51`);
    await expect(runSlaEscalation({ ...env, DB: dbFailingOn("UPDATE assr_cases") })).rejects.toThrow("db down");
    expect(await escalationTargets()).toEqual([ASSIGNEE_ID]);
  });

  test("an alert run that dies while saving its flags leaves no breach in the case history", async () => {
    await seedCase({ id: 61, assignedTo: ASSIGNEE_ID, elapsedHours: 30, targetDays: 1, alertsFired: HALF_AND_APPROACHING });
    await expect(runAssrAlerts({ ...env, DB: dbFailingOn("UPDATE assr_stage_history") })).rejects.toThrow("db down");
    const rows = await env.DB.prepare(`SELECT id FROM assr_activity WHERE assr_id = 61`).all();
    expect(rows.results).toHaveLength(0);
  });
});
