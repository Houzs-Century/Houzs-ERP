import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

type Call = { table: string; ops: Array<[string, unknown[]]> };
const calls: Call[] = [];

function builder(table: string) {
  const call: Call = { table, ops: [] };
  calls.push(call);
  const b: Record<string, unknown> = {};
  for (const op of ["select", "or", "eq", "in", "ilike", "order", "limit", "not"]) {
    b[op] = (...args: unknown[]) => (call.ops.push([op, args]), b);
  }
  b.then = (resolve: (v: unknown) => void) => resolve({ data: table === "staff" ? [{ id: "staff-7" }] : [], error: null });
  return b;
}

vi.mock("../src/db/supabase", () => ({ isSupabaseConfigured: () => true, getSupabaseService: () => ({ from: (t: string) => builder(t) }) }));
vi.mock("../src/services/orgScope", () => ({ subtreeUserIds: async (_e: unknown, id: number) => [id], agentNamesForUserIds: async () => [] }));

const { runGlobalSearch, openableTypes, DOOR_OF } = await import("../src/routes/search");
const { scmAreaGuard, scmDoorReadable } = await import("../src/scm/middleware/area-guard");
const { requireScmAccess } = await import("../src/middleware/auth");

const env = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) } } as unknown as Parameters<typeof runGlobalSearch>[1];
type User = NonNullable<Parameters<typeof scmDoorReadable>[0]>;
const user = (o: Record<string, unknown>) =>
  ({ id: 7, permissions: [], permissions_set: new Set<string>(), page_access: {}, scm_l2_configured: true, ...o }) as unknown as User;

const all = user({ permissions: ["*"], permissions_set: new Set(["*"]) });
const crew = user({ page_access: { "scm.transportation": "view", "scm.sales.orders": "none" } });
const rep = user({ position_name: "Sales Executive", page_access: { "scm.sales.orders": "edit" } });
const repWithoutScm = user({ position_name: "Sales Executive", scm_l2_configured: false });
const poClerk = user({ page_access: { "scm.procurement.po": "view" } });

const search = async (u: User) => {
  const vars: Record<string, unknown> = { user: u, companyId: 7, allowedCompanyIds: [7] };
  await runGlobalSearch({ get: (k: string) => vars[k] }, env, "tan");
};
const sent = (t: string) => calls.filter((c) => c.table === t && c.ops.some(([op]) => op === "limit") && c.ops[0]![1][0] !== "doc_no");
const OWN = ["in", ["salesperson_id", ["staff-7"]]];

beforeEach(() => void (calls.length = 0));

describe("global search opens only what the caller's own lists open", () => {
  test("no order access: no order, delivery, invoice or purchase source is asked", async () => {
    await search(crew);
    for (const t of ["mfg_sales_orders", "delivery_orders", "sales_invoices", "purchase_orders", "grns", "purchase_invoices"]) expect(sent(t), t).toEqual([]);
  });

  test("one purchasing area opens that document only", () => {
    expect([...openableTypes(poClerk)].sort()).toEqual(["product", "purchase_order"]);
  });

  test("a salesperson's rows are their own, as on each sales list", async () => {
    await search(rep);
    expect(sent("mfg_sales_orders")[0]!.ops).toContainEqual(["or", ["access_staff_ids.ov.{staff-7},open_to_all.is.true"]]);
    expect(sent("delivery_orders")[0]!.ops).toContainEqual(OWN);
    expect(sent("sales_invoices")[0]!.ops).toContainEqual(OWN);
  });

  test("returns and consignment orders follow the same row rule", async () => {
    await search(user({ page_access: { "scm.sales.returns": "view", "scm.consignment.orders": "view" } }));
    expect(sent("delivery_returns")[0]!.ops).toContainEqual(OWN);
    expect(sent("consignment_sales_orders")[0]!.ops).toContainEqual(OWN);
  });

  test("someone who sees all sales is not narrowed", async () => {
    await search(all);
    expect(calls.some((c) => c.table === "staff")).toBe(false);
    for (const t of ["mfg_sales_orders", "delivery_orders", "sales_invoices"]) expect(sent(t)).toHaveLength(1);
  });
});

const PATH_OF: Partial<Record<keyof typeof DOOR_OF, string>> = {
  sales_order: "mfg-sales-orders", product: "mfg-products", purchase_order: "mfg-purchase-orders", grn: "grns",
  delivery_order: "delivery-orders-mfg", sales_invoice: "sales-invoices", purchase_invoice: "purchase-invoices",
};

describe("each source's door is the one its router is mounted with", () => {
  const index = readFileSync(new URL("../src/scm/index.ts", import.meta.url), "utf8");

  for (const [type, path] of Object.entries(PATH_OF) as Array<[keyof typeof DOOR_OF, string]>) {
    const door = DOOR_OF[type];
    test(type, () => {
      const at = index.search(new RegExp(`scm\\.use\\(\\s*"/${path}/\\*",\\s*scmAreaGuard\\(`));
      expect(at).toBeGreaterThan(-1);
      const mount = index.slice(at, at + 160);
      expect(mount).toContain(`scmAreaGuard("${door.area}"`);
      expect(mount.split("\n")[0]!.includes("openRead: true")).toBe(door.openRead);
      expect(/readInheritsFrom: "([^"]+)"/.exec(mount)?.[1] ?? null).toBe(door.inheritsFrom);
    });

    for (const [who, u] of Object.entries({ all, crew, rep, repWithoutScm, poClerk })) {
      test(`${type}: ${who} gets the same answer as the real doors`, async () => {
        const app = new Hono<{ Variables: { user: User } }>();
        app.use("*", async (c, next) => { c.set("user", u); await next(); });
        app.use("/api/scm/*", requireScmAccess as unknown as Parameters<typeof app.use>[1]);
        app.use("/api/scm/*", scmAreaGuard(door.area, { openRead: door.openRead, ...(door.inheritsFrom ? { readInheritsFrom: door.inheritsFrom } : {}) }) as unknown as Parameters<typeof app.use>[1]);
        app.get("/api/scm/*", (c) => c.text("in"));
        expect(scmDoorReadable(u, door)).toBe((await app.request(`/api/scm/${path}`)).status === 200);
      });
    }
  }
});
