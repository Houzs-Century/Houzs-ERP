// Which projects may ALERT a person (bell number, pop-up, list dots): the ones
// they are on, or all for the project desk. Looking is not narrowed.
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { alertProjectsCondition } from "../src/routes/notifications";
import { crewNameKeys } from "../src/services/crewNames";
import src from "../src/routes/notifications.ts?raw";

async function run(sql: string, ...binds: unknown[]) {
  await env.DB.prepare(sql).bind(...binds).run();
}

beforeAll(async () => {
  await run(`INSERT INTO roles (id, name, permissions) VALUES (901, 'notice-test', '[]')`);
  for (const [id, name] of [[9001, "Pic Person"], [9002, "Sales Person"], [9003, "Driver Person"], [9004, "Helper Name"], [9005, "Task Person"], [9006, "Other Person"]] as const) {
    await run(`INSERT INTO users (id, email, name, role_id, status) VALUES (?, ?, ?, 901, 'active')`, id, `u${id}@test.local`, name);
  }
  for (const id of [8001, 8002, 8003, 8004, 8005]) {
    await run(`INSERT INTO projects (id, code, name) VALUES (?, ?, 'p')`, id, `NT-${id}`);
  }
  await run(`UPDATE projects SET pic_id = 9001 WHERE id = 8001`);
  await run(`INSERT INTO sales_reps (id, code, name, user_id) VALUES (7001, 'NT7001', 'Sales Person', 9002)`);
  await run(`INSERT INTO project_sales_attendees (project_id, sales_rep_id) VALUES (8002, 7001)`);
  await run(`UPDATE projects SET dismantle_driver_user_id = 9003 WHERE id = 8003`);
  await run(`UPDATE projects SET setup_crew = '["Helper Name","Someone"]' WHERE id = 8004`);
  await run(`INSERT INTO project_checklist (project_id, title, owner_user_id) VALUES (8005, 't', 9005)`);
});

async function alerted(id: number, name: string, permissions: string[], fleetNames: string[] = []): Promise<number[] | "all"> {
  const cond = alertProjectsCondition({ id, crewNames: crewNameKeys([name, ...fleetNames]), permissions });
  if (!cond) return "all";
  const q = new SQLiteSyncDialect().sqlToQuery(cond);
  const rows = await env.DB.prepare(`SELECT id FROM projects WHERE (${q.sql}) AND id BETWEEN 8001 AND 8005 ORDER BY id`)
    .bind(...q.params)
    .all<{ id: number }>();
  return rows.results.map((r) => r.id);
}

describe("project alerts go to the people on the project", () => {
  it("PIC, sales attending, crew by id, crew by name, task owner: only their own", async () => {
    expect(await alerted(9001, "Pic Person", [])).toEqual([8001]);
    expect(await alerted(9002, "Sales Person", [])).toEqual([8002]);
    expect(await alerted(9003, "Driver Person", [])).toEqual([8003]);
    expect(await alerted(9004, "Helper Name", [])).toEqual([8004]);
    expect(await alerted(9005, "Task Person", [])).toEqual([8005]);
  });

  it("a crew member is told under any name they go by", async () => {
    expect(await alerted(9006, "Other Person", [], ["Helper Name"])).toEqual([8004]);
    expect(await alerted(9006, "Other Person", [], ["Nobody", "Helper Name"])).toEqual([8004]);
  });

  it("someone on none of them is told about none", async () => {
    expect(await alerted(9006, "Other Person", ["projects.read", "projects.write"])).toEqual([]);
  });

  it("the project desk hears all; a wildcard role without the name does not", async () => {
    expect(await alerted(9006, "Other Person", ["projects.manage"])).toBe("all");
    expect(await alerted(9006, "Other Person", ["*"])).toEqual([]);
  });

  it("the bell number and the unread feed use it, the history read does not", () => {
    expect(src).toMatch(/if \(unreadOnly\) \{\s*feedConds\.push\(\s*\.\.\.alertConds/);
    expect(src).toContain("...scopeConds,\n        ...alertConds");
  });
});
