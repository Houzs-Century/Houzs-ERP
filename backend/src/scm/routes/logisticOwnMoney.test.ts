import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { fakeSb } from "../lib/fake-postgrest";
import { logisticOverview } from "./logistic-overview";
import { lorryCapacity } from "./lorry-capacity";

vi.mock("../middleware/auth", () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); } }));

const emptyStatement = { bind: () => emptyStatement, all: async () => ({ results: [] }), first: async () => null };
const emptyDb = { prepare: () => emptyStatement };

const read = async (router: typeof logisticOverview, position: string) => {
  const app = new Hono();
  app.use("*", async (c, next) => {
    const set = (c as unknown as { set(k: string, v: unknown): void }).set.bind(c);
    set("supabase", fakeSb({}, {}, [], [], null));
    set("companyId", 1);
    set("houzsUser", { id: 7, position_name: position, permissions_set: new Set(["scm.transportation"]) });
    set("user", { id: "u1" });
    await next();
  });
  app.route("/", router);
  const res = await app.request("/", {}, { DB: emptyDb });
  const text = await res.text();
  return { status: res.status, text };
};

describe.each([["Logistic Overview", logisticOverview], ["Lorry Capacity", lorryCapacity]])("%s", (_name, router) => {
  it("sends a driver no total", async () => {
    const r = await read(router, "Driver");
    expect(r.status, r.text).toBe(200);
    expect((JSON.parse(r.text) as { moneyScope?: string }).moneyScope).toBe("own");
    expect(r.text).not.toMatch(/(Sen|_sen)"/);
  });

  it("keeps the office view", async () => {
    const r = await read(router, "Logistic Manager");
    expect(r.status, r.text).toBe(200);
    expect(r.text).toMatch(/(Sen|_sen)"/);
  });
});
