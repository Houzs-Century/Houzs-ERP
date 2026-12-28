import { describe, expect, test } from "vitest";
import { refuseProjectFileKey } from "../src/routes/lib/project-company-gate";

type World = { itemTitle?: string; crewed?: boolean; pic?: number | null; reportBy?: number | null; slipFiled?: boolean };

function ask(user: Record<string, unknown>, key: string, world: World = {}) {
  const answer = (sql: string): unknown[] => {
    if (sql.includes("SELECT 1 AS ok")) return [{ ok: 1 }];
    if (sql.includes("SELECT project_id, title FROM project_checklist")) return [{ project_id: 12, title: world.itemTitle ?? "Setup Image" }];
    if (sql.includes("FROM project_phase_photos")) return world.slipFiled ? [{ project_id: 12 }] : [];
    if (sql.includes("setup_driver_user_id")) return [{ setup_driver_user_id: world.crewed ? user.id : null, setup_crew: null, dismantle_crew: null }];
    if (sql.includes("SELECT pic_id, created_by")) return [{ pic_id: world.pic ?? null, created_by: null }];
    if (sql.includes("FROM project_sales_reports")) return world.reportBy === undefined ? [] : [{ uploaded_by: world.reportBy }];
    return [];
  };
  const stmt = (sql: string) => ({
    bind: () => stmt(sql),
    first: async () => answer(sql)[0] ?? null,
    all: async () => ({ results: answer(sql) }),
  });
  const c = {
    env: { DB: { prepare: stmt } },
    get: (k: string) => (k === "user" ? user : k === "companyId" ? 1 : undefined),
    json: (b: unknown, s?: number) => new Response(JSON.stringify(b), { status: s ?? 200 }),
  };
  return refuseProjectFileKey(c as never, key).then((res) => res?.status ?? "served");
}

const person = (position: string, pages: Record<string, string>, perms: string[] = []) => ({
  id: 5, name: "Staff", position_id: 3, position_name: position, position_policy: null, department_name: null,
  page_access: pages, permissions: perms, permissions_set: new Set(perms),
});
const viewer = person("Purchasing", { "projects.list": "view" });
const noPage = person("Calendar Viewer", { "projects.calendar": "view" });
const helper = person("Helper", { "projects.list": "view" });
const finance = person("Purchasing", { "projects.list": "view" }, ["projects.finance.view"]);

describe("an attachment link is answered only to somebody who may open its record", () => {
  test("without the Projects page or a crew seat nothing is served", async () => {
    expect(await ask(noPage, "projects/12/defect-1.jpg")).toBe(404);
    expect(await ask(noPage, "task-attach/9/1.jpg")).toBe(404);
  });

  test("the Projects page or a crew seat opens event files", async () => {
    expect(await ask(viewer, "projects/12/defect-1.jpg")).toBe("served");
    expect(await ask(noPage, "project-phase-photos/12/setup/1.jpg", { crewed: true })).toBe("served");
  });

  test("crew-only staff need their seat, except for Defect List pictures", async () => {
    expect(await ask(helper, "task-attach/9/1.jpg")).toBe(404);
    expect(await ask(helper, "task-attach/9/1.jpg", { crewed: true })).toBe("served");
    expect(await ask(helper, "task-attach/9/1.jpg", { itemTitle: "Defect List (Setup)" })).toBe("served");
  });

  test.each(["projects/12/ledger-1.pdf", "projects/12/payment-1.jpg"])("%s needs the finance right", async (key) => {
    expect(await ask(viewer, key)).toBe(404);
    expect(await ask(finance, key)).toBe("served");
  });

  test("the agreement follows the right that shows it on the project", async () => {
    const world = { itemTitle: "Agreement / Quotation" };
    expect(await ask(viewer, "task-attach/9/1.pdf", world)).toBe(404);
    expect(await ask(person("Purchasing", { "projects.list": "view" }, ["agreement.approve"]), "task-attach/9/1.pdf", world)).toBe("served");
  });

  test("a sales report is served to its own team and to finance", async () => {
    const key = "projects/12/sales-report-1.pdf";
    expect(await ask(viewer, key, { reportBy: 77 })).toBe(404);
    expect(await ask(viewer, key, { reportBy: 5 })).toBe("served");
    expect(await ask(finance, key, { reportBy: 77 })).toBe("served");
  });

  test("a crew delivery photo is served only when it is filed on an event", async () => {
    expect(await ask(viewer, "slips/2026/01/pod.jpg", { slipFiled: true })).toBe("served");
    expect(await ask(viewer, "slips/2026/01/pod.jpg")).toBe(404);
  });

  test.each(["brands/logo-1.png", "so-items/1.jpg", "mrp-list-snapshot/2.json", "mail/1/x.pdf"])("%s is not a project file", async (key) => {
    expect(await ask(viewer, key)).toBe(404);
  });
});
