import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import { matchRoute } from "./mcp-route-catalog";
import { bodyRefusal, proposeRouteChange, tierFor, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import type { ModuleSwitches } from "./mcp-store";

const user = { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: ["*"], permissions_set: new Set(["*"]), page_access: {}, scm_l2_configured: false } as unknown as AuthUser;
const ALL_ON: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }]));
function harness() {
  const filed: Record<string, unknown>[] = [];
  const deps: RouteWriteDeps = {
    user,
    read: async () => ({ ok: true, status: 200, value: {} }),
    switches: async () => ({ master: true, modules: ALL_ON }),
    twin: async () => ({ state: "none" }), createPending: async (payload) => {
      filed.push(payload);
      return `mcpx_${filed.length}`;
    },
    finish: async () => undefined,
    write: async () => ({ status: 200, body: { ok: true } }),
    audit: async () => undefined,
    now: () => 0,
    approvalsUrl: () => "https://zztest.invalid",
  };
  return { deps, filed };
}

const so = () => {
  const hit = matchRoute("POST", "/api/scm/mfg-sales-orders");
  if (!hit) throw new Error("SO create is not catalogued");
  return hit.route;
};
const draft = (extra: Record<string, unknown> = {}, line: Record<string, unknown> = {}) => ({
  asDraft: true,
  customerName: "ZZTEST Customer",
  phone: "0120000000",
  customerSoNo: "ZZTEST-PO-1",
  items: [{ itemCode: "ZZTEST-ITEM", itemGroup: "others", qty: 2, variants: { depth: "24" }, ...line }],
  ...extra,
});

describe("SO create through the AI (review 2026-12-17): a DRAFT, high, priced only by the ERP", () => {
  it("is high, reviewed, and lists the fields the create reads", () => {
    const r = so();
    expect(r.tier).toBe("high");
    expect(r.reviewed).toBe(true);
    expect(r.body).toEqual(expect.arrayContaining(["asDraft", "customerName", "phone", "items", "customerSoNo", "soDate", "processingDate", "customerDeliveryDate", "salespersonId", "note"]));
    expect(tierFor(r, draft()).tier).toBe("high");
  });

  it("a draft with catalogue-priced lines passes", () => {
    expect(bodyRefusal(so(), draft())).toBeNull();
  });

  it("must be a draft", () => {
    expect(bodyRefusal(so(), draft({ asDraft: false }))).toMatch(/asDraft/);
    const { asDraft: _drop, ...noDraft } = draft();
    expect(bodyRefusal(so(), noDraft)).toMatch(/asDraft/);
  });

  it("no typed price, cost, discount, RM 0 line, extra add-on amount or promo on any line", () => {
    for (const line of [{ unitPriceSen: 1 }, { unitCostSen: 1 }, { discountSen: 100 }, { zeroPriceIntended: true }, { cartLineKey: "k1" }, { variants: { extraAddonAmountRM: 50 } }, { variants: { pwpCode: "ZZTEST" } }, { variants: { freeGift: true } }, { variants: { freeItem: true } }]) {
      expect(bodyRefusal(so(), draft({}, line)), JSON.stringify(line)).toMatch(/cannot be sent through the AI on this route/);
    }
  });

  it("no payments, deposit, delivery fee, add-ons, bank or file fields", () => {
    for (const extra of [{ payments: [] }, { depositSen: 100 }, { paymentMethod: "CASH" }, { applyDeliveryFee: true }, { additionalDeliveryFee: 10 }, { addons: [] }, { approvalCode: "1" }, { transferTo: "x" }, { bankAccount: "1" }, { receiptImageKey: "k" }, { signatureB64: "x" }]) {
      expect(bodyRefusal(so(), draft(extra)), JSON.stringify(extra)).not.toBeNull();
    }
  });

  it("the proposal names the salesperson (commission) and the customer account plainly, or says they were not sent", async () => {
    const h = harness();
    const out = await proposeRouteChange(h.deps, { method: "POST", path: "/api/scm/mfg-sales-orders", body: draft({ salespersonId: "ZZTEST-STAFF-1", debtorCode: "ZZTEST-D-1" }), company: null, beforePath: null, title: null });
    expect(out.isError, out.text).toBe(false);
    const summary = String(h.filed[0]?.summary);
    expect(summary).toMatch(/Salesperson \(gets the commission\): ZZTEST-STAFF-1/);
    expect(summary).toMatch(/Customer account \(debtor code\): ZZTEST-D-1/);
    expect(h.filed[0]?.tier).toBe("high");
    const bare = harness();
    expect((await proposeRouteChange(bare.deps, { method: "POST", path: "/api/scm/mfg-sales-orders", body: draft(), company: null, beforePath: null, title: null })).isError).toBe(false);
    expect(String(bare.filed[0]?.summary)).toMatch(/Salesperson \(gets the commission\): not sent \(the ERP decides\)/);
  });
});
