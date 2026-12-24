import { describe, expect, it } from "vitest";
import { confirmRouteAction, needsErpApproval, proposeRouteChange, WRITE_MODULES, type RouteWriteDeps, type RouteWriteRequest } from "./mcp-route-writes";
import type { ModuleSwitches, PendingAction } from "./mcp-store";
import type { AuthUser } from "./auth";

const PATH = "/api/fleet-maintenance/breakdowns/ZZTEST-1";
const user = { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: ["*"], permissions_set: new Set(["*"]), page_access: {}, scm_l2_configured: false } as unknown as AuthUser;
const ALL_ON: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }]));

function harness(modules: ModuleSwitches = ALL_ON) {
  const filed: Record<string, unknown>[] = [];
  const writes: string[] = [];
  const deps: RouteWriteDeps = {
    user,
    read: async () => ({ ok: true, status: 200, value: { case: { notes: "ZZTEST before", status: "open" } } }),
    switches: async () => ({ master: true, modules }),
    twin: async () => ({ state: "none" }), createPending: async (payload) => {
      filed.push(payload);
      return `mcpx_${filed.length}`;
    },
    finish: async () => undefined,
    write: async (_id, _m, path) => {
      writes.push(path);
      return { status: 200, body: { ok: true } };
    },
    audit: async () => undefined,
    now: () => 0,
    approvalsUrl: () => "https://zztest.invalid",
  };
  return { deps, filed, writes };
}

const req = (body: Record<string, unknown>, minTier?: unknown): RouteWriteRequest => ({ method: "PATCH", path: PATH, body, company: null, beforePath: null, title: null, ...(minTier === undefined ? {} : { minTier: minTier as "high" }) });
const rowOf = (payload: Record<string, unknown>): PendingAction => ({ id: "mcpx_1", kind: "route", summary: "ZZTEST", payload });

describe("minTier: a tool can raise a call to high, never lower it", () => {
  it("a normal route with minTier high needs the in-app Approve and the module's high-risk switch", async () => {
    const off = harness({ ...ALL_ON, fleet: { on: true, high: false } });
    const refused = await proposeRouteChange(off.deps, req({ notes: "ZZTEST after" }, "high"));
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/High-risk changes in fleet/);
    expect((await proposeRouteChange(off.deps, req({ notes: "ZZTEST after" }))).isError).toBe(false);

    const h = harness();
    const out = await proposeRouteChange(h.deps, req({ notes: "ZZTEST after" }, "high"));
    expect(JSON.parse(out.text).tier).toBe("high");
    const payload = h.filed[0]!;
    expect(payload.gateTier).toBe("high");
    expect(needsErpApproval(rowOf(payload))).toBe(true);
    const inChat = await confirmRouteAction(h.deps, rowOf(payload), "zztest-client", false);
    expect(inChat.note).toBe("high risk outside the ERP approval");
    expect(h.writes).toEqual([]);
    expect((await confirmRouteAction(h.deps, rowOf(payload), "erp-approval", true)).isError).toBe(false);
    expect(h.writes).toEqual([PATH]);
  });

  it("cannot lower a high route", async () => {
    const h = harness();
    await proposeRouteChange(h.deps, req({ status: "closed" }, "high"));
    expect(h.filed[0]?.tier).toBe("high");
    expect(needsErpApproval(rowOf(h.filed[0]!))).toBe(true);
  });

  it("any value other than high is ignored", async () => {
    for (const bogus of ["normal", "low", "HIGH", 1, null, { tier: "high" }]) {
      const h = harness();
      await proposeRouteChange(h.deps, req({ notes: "ZZTEST after" }, bogus));
      expect(h.filed[0]?.tier, JSON.stringify(bogus)).toBe("normal");
      expect(h.filed[0]?.gateTier, JSON.stringify(bogus)).toBeUndefined();
      const hi = harness();
      await proposeRouteChange(hi.deps, req({ status: "closed" }, bogus));
      expect(hi.filed[0]?.tier, JSON.stringify(bogus)).toBe("high");
    }
  });
});
