import { describe, expect, it } from "vitest";
import { matchRoute } from "./mcp-route-catalog";
import { bodyRefusal, tierFor } from "./mcp-route-writes";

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
});
