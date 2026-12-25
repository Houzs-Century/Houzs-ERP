// @ts-expect-error the Node types are not part of this tsconfig; the shape used here is typed as Sql below
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import type { AuthUser } from "./auth";
import { fakeSb, type Row } from "../scm/lib/fake-postgrest";

const state = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]> }));
vi.mock("../db/supabase", async (load) => ({ ...(await load<typeof import("../db/supabase")>()), getSupabaseService: () => fakeSb(state.tables as Record<string, Row[]>) }));

const { default: recordReads } = await import("../routes/mcpRecordReads");
const { default: tableLayouts } = await import("../routes/tableLayouts");
const { MCP_INNER_HEADER, mcpInnerSecret } = await import("./mcp-inner");
const { beforePathFor, matchRoute } = await import("./mcp-route-catalog");
const { gatesPass } = await import("./mcp-route-writes");

const person = (perms: string[], over: Partial<AuthUser> = {}): AuthUser =>
  ({ id: 9, email: "zztest@houzs.test", name: "ZZTEST", status: "active", permissions: perms, permissions_set: new Set(perms), page_access: {}, position_id: null, position_name: null, scm_l2_configured: false, ...over }) as unknown as AuthUser;
const OWNER = person(["*"]);

type Sql = { exec: (q: string) => void; prepare: (q: string) => { all: (...v: string[]) => Record<string, unknown>[]; get: (...v: string[]) => Record<string, unknown> | undefined; run: (...v: (string | number | null)[]) => { changes: number } } };
let sql: Sql;
beforeEach(() => {
  state.tables = {};
  sql = new DatabaseSync(":memory:") as Sql;
  sql.exec(`CREATE TABLE table_layouts (id INTEGER PRIMARY KEY, company_id INT, user_id INT, table_key TEXT, name TEXT, layout TEXT, is_shared INT DEFAULT 0);
    CREATE TABLE project_forecast (id INTEGER PRIMARY KEY, company_id INT, project_id INT, line_key TEXT, amount_sen INT);
    CREATE TABLE project_checklist_attachments (id INT, company_id INT, item_id INT, file_name TEXT, archived_at TEXT);`);
});
const DB = {
  prepare: (q: string) => ({
    bind: (...v: unknown[]) => ({
      all: async () => ({ results: sql.prepare(q).all(...(v as string[])) }),
      first: async () => sql.prepare(q).get(...(v as string[])) ?? null,
      run: async () => ({ meta: { changes: Number(sql.prepare(q).run(...(v as string[])).changes) } }),
    }),
  }),
};

function site(user: AuthUser, company = 1) {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", async (c, next) => {
    c.set("user", user);
    c.set("companyId", company);
    c.set("allowedCompanyIds", [1, 2]);
    await next();
  });
  app.route("/api/record-reads", recordReads);
  app.route("/api/table-layouts", tableLayouts);
  const call = (path: string, method = "GET") => app.request(path, { method, headers: { [MCP_INNER_HEADER]: mcpInnerSecret() } }, { DB });
  const before = (path: string) => {
    const hit = matchRoute("DELETE", path);
    const page = hit && beforePathFor(hit.route, hit.params);
    if (!page) throw new Error(`no before page for ${path}`);
    return call(page);
  };
  return { call, before };
}

describe("own column layout: the card reads the one row the ERP deletes", () => {
  const KEY = "dg:zztest";
  const add = (company: number, name: string | null, key = KEY) => sql.prepare("INSERT INTO table_layouts (company_id, user_id, table_key, name, layout) VALUES (?, 9, ?, ?, '{}')").run(company, key, name);
  const left = () => sql.prepare("SELECT company_id, name FROM table_layouts ORDER BY id").all().map((r) => ({ ...r }));

  it("a saved view beside it, or the same layout in the other company, does not get in the way", async () => {
    add(1, null);
    add(1, "MY VIEW");
    add(2, null);
    const s = site(person([]));
    const got = await s.before(`/api/table-layouts/${KEY}`);
    expect(got.status).toBe(200);
    expect(await got.json()).toMatchObject({ company_id: 1, name: null });
    expect((await s.call(`/api/table-layouts/${KEY}`, "DELETE")).status).toBe(200);
    expect(left()).toEqual([{ company_id: 1, name: "MY VIEW" }, { company_id: 2, name: null }]);
  });

  it("nothing of your own here: no card", async () => {
    add(1, "MY VIEW");
    add(2, null);
    expect((await site(person([])).before(`/api/table-layouts/${KEY}`)).status).toBe(404);
  });

  it("a board shared by both companies is read whichever company holds the row", async () => {
    add(1, null, "dg:dg-last-mile");
    expect((await site(person([]), 2).before("/api/table-layouts/dg:dg-last-mile")).status).toBe(200);
  });
});

describe("a typed forecast amount is shown only to a person the ERP lets see it", () => {
  const PATH = "/api/project-forecast/5/rental";
  beforeEach(() => {
    sql.exec("INSERT INTO project_forecast (company_id, project_id, line_key, amount_sen) VALUES (1, 5, 'rental', 123400)");
  });
  it("finance hidden: refused, and no amount in the answer", async () => {
    const res = await site(person(["projects.write"], { position_id: 3, position_name: "Sales Executive" })).before(PATH);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("1234");
  });
  it("a finance viewer reads it, as the ERP's own page lets them", async () => {
    expect((await site(person(["projects.write", "projects.finance.view"], { position_id: 3, position_name: "BD" })).before(PATH)).status).toBe(200);
  });
  it("the owner reads it; the other company does not", async () => {
    expect(await (await site(OWNER).before(PATH)).json()).toMatchObject({ amount_sen: 123400 });
    expect((await site(OWNER, 2).before(PATH)).status).toBe(404);
  });
});

describe("the other rows opened from staff's own activity", () => {
  it("a task file already removed is not offered again", async () => {
    sql.exec("INSERT INTO project_checklist_attachments VALUES (7, 1, 3, 'zztest.pdf', NULL), (8, 1, 3, 'gone.pdf', '2026-12-01')");
    expect((await site(OWNER).before("/api/projects/checklist/attachments/7")).status).toBe(200);
    expect((await site(OWNER).before("/api/projects/checklist/attachments/8")).status).toBe(404);
  });

  it("a combo price: live, this company's, and only for a person who may change SCM settings", async () => {
    state.tables.sofa_combo_pricing = [
      { id: "c1", company_id: 1, base_model: "ZZTEST", deleted_at: null },
      { id: "c2", company_id: 1, base_model: "ZZTEST", deleted_at: "2026-12-01" },
      { id: "c3", company_id: 2, base_model: "ZZTEST", deleted_at: null },
    ];
    expect((await site(OWNER).before("/api/scm/sofa-combos/c1")).status).toBe(200);
    expect((await site(OWNER).before("/api/scm/sofa-combos/c2")).status).toBe(404);
    expect((await site(OWNER).before("/api/scm/sofa-combos/c3")).status).toBe(404);
    expect((await site(person(["scm.access"], { position_id: 3 })).before("/api/scm/sofa-combos/c1")).status).toBe(403);
  });

  it("the starting-balance tick: only a live one, and only with the cash book's own permission", async () => {
    state.tables.acc_daily_bank_voucher_skips = [
      { id: "s1", company_id: 1, pv_id: "pv1", ticked_by: "ZZTEST", unticked_at: null },
      { id: "s2", company_id: 1, pv_id: "pv2", ticked_by: "ZZTEST", unticked_at: "2026-12-01" },
    ];
    const at = "/api/scm/accounting/daily-bank/skips";
    expect((await site(OWNER).before(`${at}/pv1`)).status).toBe(200);
    expect((await site(OWNER).before(`${at}/pv2`)).status).toBe(404);
    expect((await site(OWNER).before(`${at}/never-ticked`)).status).toBe(404);
    const route = matchRoute("DELETE", `${at}/pv1`)?.route;
    expect(route && gatesPass(person([]), route.gates, "DELETE").ok).toBe(false);
  });

  it("a compartment add-on: this company's row, and only for a person who may change SCM settings", async () => {
    state.tables.compartment_fabric_tier_overrides = [{ compartment_id: "1S", company_id: 1, tier2_delta: 50 }, { compartment_id: "1S", company_id: 2, tier2_delta: 80 }];
    const at = "/api/scm/fabric-tier-addon/compartment-special/1S";
    expect(await (await site(OWNER).before(at)).json()).toMatchObject({ tier2_delta: 50 });
    expect((await site(person(["scm.access"], { position_id: 3 })).before(at)).status).toBe(403);
  });

  it("a work order part is read only on the work order it is on", async () => {
    state.tables.lorry_work_order_parts = [{ id: "p1", work_order_id: "w1", description: "ZZTEST" }];
    expect((await site(OWNER).before("/api/fleet-maintenance/work-orders/w1/parts/p1")).status).toBe(200);
    expect((await site(OWNER).before("/api/fleet-maintenance/work-orders/w2/parts/p1")).status).toBe(404);
  });
});
