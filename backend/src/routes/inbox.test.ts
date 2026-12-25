import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({ mine: vi.fn() }));
vi.mock("../db/client", () => ({ getDb: () => ({}) }));
vi.mock("./notifications", () => ({ alertProjectIds: (...a: unknown[]) => h.mine(...a) }));
import inbox, { wholeDays } from "./inbox";

const LATE = { id: 41, assr_no: "ASSR/2611-004", customer_name: "Tan", stage: "pending_review", deadline_at: "2026-12-01", assigned_to: 7, days_overdue: 6.7 };
const TABLES: Record<string, (sql: string) => unknown[]> = {
  late: () => [LATE],
  standing: () => [{ id: 42, assr_no: "ASSR/2611-005", customer_name: null, stage: "pending_solution", days_in_stage: 5.9 }],
  defects: () => [{ id: 3, phase: "dismantle", reported_by_role: "logistic", item_code: null, item_description: "Table top", reported_at: "", project_id: 88, project_name: "HOMELOVE @ MITEC" }],
  coming: () => [{ id: 90, code: "P90", name: "MYHOME @ IOI", brand: "AKEMI", stage: "confirmed", venue: "IOI", start_date: "2026-12-30", end_date: null }],
};
const which = (sql: string) => (sql.includes("days_in_stage >= 4") ? "standing" : sql.includes("days_overdue") ? "late" : sql.includes("project_defects") ? "defects" : sql.includes("p.start_date, p.end_date") ? "coming" : "");

async function home(perms: string[], broken: string | null = null) {
  const asked: Array<{ sql: string; args: unknown[] }> = [];
  const put = vi.fn(async () => {});
  const statement = (sql: string, args: unknown[] = []): object => ({
    bind: (...a: unknown[]) => statement(sql, a),
    all: async () => {
      asked.push({ sql, args });
      const kind = which(sql);
      if (kind && kind === broken) throw new Error("the database did not answer");
      return { results: TABLES[kind]?.(sql) ?? [] };
    },
  });
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use("*", async (c, next) => { c.set("user", { id: 7, name: "Mei", permissions: perms }); c.set("allowedCompanyIds", [1]); await next(); });
  app.route("/", inbox);
  const res = await app.request("/", {}, { DB: { prepare: (sql: string) => statement(sql) }, SESSION_CACHE: { get: async () => null, put } });
  const body = await res.json() as { incomplete: boolean } & Record<string, Array<{ id: number; title: string; subtitle: string; link: string }>>;
  return { body, asked, put, sqlOf: (kind: string) => asked.find((a) => which(a.sql) === kind) };
}

beforeEach(() => { vi.clearAllMocks(); h.mine.mockResolvedValue([88, 90]); });

describe("the home page's list", () => {
  test("every row opens its own record and reads as a sentence", async () => {
    const { body } = await home(["service_cases.read", "projects.read"]);
    expect(body.blockers.map((x) => [x.title, x.subtitle, x.link])).toEqual([
      ["ASSR/2611-004", "Tan · 6 days past the due date", "/assr/41"],
      ["Defect: Table top", "HOMELOVE @ MITEC · found at dismantling by logistics", "/projects/88"],
      ["ASSR/2611-005", expect.stringMatching(/^No customer name · .+ for 5 days$/), "/assr/42"],
    ]);
    expect(JSON.stringify(body.blockers.map((x) => x.subtitle))).not.toMatch(/pending_|SLA/);
    expect(body.this_week).toEqual([expect.objectContaining({ title: "MYHOME @ IOI", subtitle: "Starts 2026/12/30 · IOI", link: "/projects/90" })]);
  });

  test("days are whole days gone by, as the case page counts them", () => {
    expect([0.4, 1, 3.67, 4].map(wholeDays)).toEqual([0, 1, 3, 4]);
    expect(wholeDays("3.67" as unknown as number)).toBe(3);
  });

  test("a case held by two people is on the list of both", async () => {
    const { sqlOf } = await home(["service_cases.read"]);
    expect(sqlOf("late")?.sql).toContain("c.assigned_to_2 = ?");
    expect(sqlOf("late")?.args).toEqual([7, 7]);
    expect(sqlOf("standing")?.args).toEqual([7, 7]);
  });

  test("a late case nobody holds goes to those who hand cases out, and says so", async () => {
    expect((await home(["service_cases.read"])).sqlOf("late")?.sql).not.toContain("assigned_to IS NULL");
    const real = TABLES.late!;
    TABLES.late = () => [{ ...LATE, assigned_to: null }];
    const { body, sqlOf } = await home(["service_cases.read", "service_cases.manage"]);
    TABLES.late = real;
    expect(sqlOf("late")?.sql).toContain("assigned_to IS NULL");
    expect(body.blockers[0]?.subtitle).toBe("Tan · 6 days past the due date · nobody has it yet");
  });

  test("defects and events ahead come only from the projects the person is on", async () => {
    const { sqlOf } = await home(["projects.read"]);
    expect(sqlOf("defects")?.sql).toContain("p.id IN (88,90)");
    expect(sqlOf("coming")?.sql).toContain("p.id IN (88,90)");
    h.mine.mockResolvedValue([]);
    expect((await home(["projects.read"])).sqlOf("defects")?.sql).toContain("AND 1=0");
    h.mine.mockResolvedValue(null);
    expect((await home(["projects.read"])).sqlOf("defects")?.sql).not.toContain("p.id IN");
  });

  test("a part that failed is named as missing and the half list is not kept", async () => {
    const whole = await home(["service_cases.read", "projects.read"]);
    expect(whole.body.incomplete).toBe(false);
    expect(whole.put).toHaveBeenCalled();
    const half = await home(["service_cases.read", "projects.read"], "coming");
    expect(half.body.incomplete).toBe(true);
    expect(half.body.blockers).toHaveLength(3);
    expect(half.put).not.toHaveBeenCalled();
  });
});
