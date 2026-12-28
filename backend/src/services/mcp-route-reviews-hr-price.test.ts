import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import type { DocRead } from "./mcp-get-document";
import { confirmRouteAction, proposeRouteChange, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import type { PendingAction } from "./mcp-store";

const owner = { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: ["*"], permissions_set: new Set(["*"]), page_access: {} } as unknown as AuthUser;

function world(page: () => unknown) {
  const rows: PendingAction[] = [];
  const log = { writes: 0 };
  const deps: RouteWriteDeps = {
    user: owner,
    read: async (): Promise<DocRead> => ({ ok: true, status: 200, value: page() }),
    switches: async () => ({ master: true, modules: Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }])) }),
    twin: async () => ({ state: "none" }),
    createPending: async (payload, summary) => {
      rows.push({ id: "zz0", kind: "route", payload, summary });
      return "zz0";
    },
    finish: async () => undefined,
    write: async () => {
      log.writes++;
      return { status: 200, body: { ok: true } };
    },
    audit: async () => undefined,
    now: () => 0,
    approvalsUrl: () => "https://zztest.invalid",
  };
  const ask = async (method: string, path: string, body: unknown, company: string) => {
    const out = await proposeRouteChange(deps, { method, path, body, company, beforePath: null, title: null });
    return { ok: !out.isError, text: out.isError ? out.text : (JSON.parse(out.text) as { summary: string }).summary };
  };
  const approve = async () => (await confirmRouteAction(deps, rows[0], "zz", true, "JVBERi0=", undefined, "1234")).text;
  return { ask, approve, log };
}

describe("the late minutes card", () => {
  const data = { late: 24 };
  const page = () => ({ employees: [{ id: 12, name: "ZZTEST Person", empNo: "ZZTEST-12" }], days: [{ workDate: "2026-12-03", shiftStart: "09:00", clockIn: "09:24", punchLateMin: 24, lateMin: data.late, adjustment: null }], locked: false });
  const send = (lateMin: number) => ({ employeeId: 12, workDate: "2026-12-03", lateMin, reason: "ZZTEST reason" });

  it("names the person, the day and the minutes before and after", async () => {
    data.late = 24;
    const card = await world(page).ask("PUT", "/api/hr/late-days", send(0), "HOUZS");
    expect(card.ok).toBe(true);
    for (const piece of ["ZZTEST Person", "ZZTEST-12", "24 minutes", "0 minutes (not late)", "ZZTEST reason"]) expect(card.text).toContain(piece);
  });

  it("refuses a figure that is not lower than the clock's", async () => {
    data.late = 24;
    const card = await world(page).ask("PUT", "/api/hr/late-days", send(30), "HOUZS");
    expect(card.ok).toBe(false);
    expect(card.text).toContain("must be lower");
  });

  it("does not run when the day changed after the card was made", async () => {
    data.late = 24;
    const h = world(page);
    await h.ask("PUT", "/api/hr/late-days", send(0), "HOUZS");
    data.late = 10;
    expect(await h.approve()).toContain("Not done");
    expect(h.log.writes).toBe(0);
  });
});

describe("the POS sofa price level card", () => {
  const data: { tier: string | null; bedframe: string | null } = { tier: null, bedframe: null };
  const page = () => ({ fabrics: [{ id: "f-1", fabric_code: "ZZTEST-01", fabric_description: "ZZTEST Linen", sofa_price_tier: "PRICE_2", pos_sofa_price_tier: data.tier, pos_bedframe_price_tier: data.bedframe }] });
  const path = "/api/scm/fabric-tracking/pos-sofa-tier";
  const send = (tier: string) => ({ ids: ["f-1"], tier });

  it("takes the list of fabrics and shows each by name, before and after", async () => {
    data.tier = null;
    const card = await world(page).ask("PATCH", path, send("PRICE_4"), "2990");
    expect(card.ok, card.text).toBe(true);
    for (const piece of ["ZZTEST-01", "ZZTEST Linen", "Price 5 (FL)", "Sofas in this fabric", "2990 till"]) expect(card.text).toContain(piece);
  });

  it("says bedframes when it is their level, and where it comes from while nobody set it", async () => {
    Object.assign(data, { tier: "PRICE_3", bedframe: null });
    const card = await world(page).ask("PATCH", path, { ...send("PRICE_FTL"), category: "BEDFRAME" }, "2990");
    expect(card.ok, card.text).toBe(true);
    for (const piece of ["Bedframes in this fabric sell at Price 6 (FTL)", "Price 3 (HL), as its sofas -> Price 6 (FTL)", "unless somebody changes the bedframe"]) expect(card.text).toContain(piece);
    expect(card.text).not.toMatch(/Sofas in/);
    data.bedframe = "PRICE_FTL";
    expect((await world(page).ask("PATCH", path, { ...send("PRICE_FTL"), category: "BEDFRAME" }, "2990")).text).toContain("already sells bedframes at Price 6 (FTL)");
    expect((await world(page).ask("PATCH", path, { ...send("PRICE_FTL"), category: "MATTRESS" }, "2990")).text).toContain("must be SOFA or BEDFRAME");
  });

  it("refuses when the fabric already sells at that level", async () => {
    data.tier = "PRICE_4";
    const card = await world(page).ask("PATCH", path, send("PRICE_4"), "2990");
    expect(card.ok).toBe(false);
    expect(card.text).toContain("already sells sofas at Price 5 (FL)");
  });

  it("does not run when the level changed after the card was made", async () => {
    data.tier = null;
    const h = world(page);
    await h.ask("PATCH", path, send("PRICE_4"), "2990");
    data.tier = "PRICE_3";
    expect(await h.approve()).toContain("Not done");
    expect(h.log.writes).toBe(0);
  });
});
