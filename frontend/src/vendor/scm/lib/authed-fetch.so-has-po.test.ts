import { beforeEach, describe, expect, test, vi } from "vitest";
import { AUTH_TOKEN_KEY } from "../../../lib/authToken";
import { authedFetch, soHasPoMessage } from "./authed-fetch";
import { registerDialogService, type ConfirmOpts } from "./dialog-service";


const soHasPo409 = () => new Response(JSON.stringify({
  error: "so_has_po",
  reason: "This Sales Order already has PO(s): 2990-PO-2611-036.",
  poNumbers: ["2990-PO-2611-036"],
  lines: [
    { soItemId: "a", soDocNo: "2990-SO-2608-042", itemCode: "XAMMAR-1A(LHF)", poNumber: "2990-PO-2611-036" },
    { soItemId: "b", soDocNo: "2990-SO-2608-042", itemCode: "XAMMAR-2A(RHF)", poNumber: "2990-PO-2611-036" },
  ],
}), { status: 409 });

const asked: ConfirmOpts[] = [];
let answer = true;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem(AUTH_TOKEN_KEY, "test-token");
  vi.restoreAllMocks();
  asked.length = 0;
  registerDialogService({
    confirm: (o) => { asked.push(o); return Promise.resolve(answer); },
    notify: () => Promise.resolve(),
  });
});

describe("so_has_po", () => {
  test("Continue replays the same body with confirmDuplicatePo", async () => {
    answer = true;
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(soHasPo409())
      .mockResolvedValueOnce(new Response(JSON.stringify({ created: [{ poNumber: "2990-PO-2611-050" }] }), { status: 201 }));

    const res = await authedFetch<{ created: Array<{ poNumber: string }> }>("/mfg-purchase-orders/from-sos", {
      method: "POST",
      body: JSON.stringify({ picks: [{ soItemId: "a", qty: 1 }, { soItemId: "b", qty: 1 }], fromMrp: true }),
    });

    expect(res.created[0]?.poNumber).toBe("2990-PO-2611-050");
    expect(asked[0]?.title).toBe("This order already has a PO");
    expect(asked[0]?.body).toMatch(/This order already has a PO \(2990-PO-2611-036\)/);
    expect(asked[0]?.body).toMatch(/XAMMAR-1A\(LHF\) \(2990-SO-2608-042\)/);
    const replay = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(replay).toMatchObject({ fromMrp: true, confirmDuplicatePo: true });
  });

  test("stopping generates no PO and says so", async () => {
    answer = false;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(soHasPo409());

    await expect(authedFetch("/mfg-purchase-orders", {
      method: "POST",
      body: JSON.stringify({ items: [{ soItemId: "a" }] }),
    })).rejects.toThrow(/No purchase order was generated/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("the prompt says where MRP is sending each PO now (owner 2026-11-19)", () => {
  const body = (lines: unknown[], extra: Record<string, unknown> = {}) =>
    `409 ${JSON.stringify({ error: "so_has_po", poNumbers: ["HC-PO-2611-143", "HC-PO-2611-256"], lines, ...extra })}`;
  test("POs given to other orders are named with the order they went to", () => {
    const msg = soHasPoMessage(body([
      { itemCode: "AKEMI ULTIMATE MATT (SK)", soDocNo: "HC-SO-003726", poNumber: "HC-PO-2611-143", assignedTo: ["HC-SO-012294"], coversThisSo: false },
      { itemCode: "AKEMI ULTIMATE MATT (SK)", soDocNo: "HC-SO-003726", poNumber: "HC-PO-2611-256", assignedTo: ["HC-SO-2611-174"], coversThisSo: false },
    ]));
    expect(msg).toContain("Ordered on HC-PO-2611-143, but those goods now go to HC-SO-012294 (that order is ahead in the queue)");
    expect(msg).toContain("Ordered on HC-PO-2611-256, but those goods now go to HC-SO-2611-174");
    expect(msg.startsWith("This order had a PO before (HC-PO-2611-143, HC-PO-2611-256), but those goods were given to other orders")).toBe(true);
    expect(msg).toContain("Nothing is coming for this order now, so it needs a new PO.");
    expect(msg).toContain("so nothing is ordered twice");
  });
  test("a PO still covering this order warns of a double order", () => {
    const msg = soHasPoMessage(body([
      { itemCode: "XAMMAR-1A(LHF)", soDocNo: "2990-SO-2608-042", poNumber: "2990-PO-2611-036", assignedTo: ["2990-SO-2608-042"], coversThisSo: true },
    ]));
    expect(msg.startsWith("This order already has a PO (HC-PO-2611-143, HC-PO-2611-256), and some of its goods are still coming")).toBe(true);
    expect(msg).toContain("Be careful");
    expect(msg).toContain("would order the same goods twice");
  });
  test("a received PO is described as stock, never as 'not given to any order yet' (2990-PO-2611-131)", () => {
    const hr = { itemCode: "ANNSA-HEADREST", soDocNo: "2990-SO-2609-030", poNumber: "2990-PO-2611-131", assignedTo: [], coversThisSo: false, orderedQty: 1, receivedQty: 1 };
    const msg = `409 ${JSON.stringify({ error: "so_has_po", poNumbers: ["2990-PO-2611-131"], lines: [
      { ...hr, itemCode: "ANNSA-2S" }, hr, hr,
    ] })}`;
    const text = soHasPoMessage(msg);
    expect(text.startsWith("This order's PO (2990-PO-2611-131) has already been received: its goods are in stock, not on order.")).toBe(true);
    expect(text).toContain("Ordered on 2990-PO-2611-131 - already received, the goods are in stock (not on order)");
    expect(text).not.toContain("not given to any order yet");
    expect(text).not.toContain("given to other orders");
  });
  test("an unread assignment keeps the prompt and says so", () => {
    const msg = soHasPoMessage(body([{ itemCode: "X", soDocNo: "S", poNumber: "P", assignedTo: null, coversThisSo: null }], { assignmentError: "mrp_load_failed" }));
    expect(msg).toContain("We could not check where its goods are going (mrp_load_failed)");
  });
});
