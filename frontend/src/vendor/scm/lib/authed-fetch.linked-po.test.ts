/* Owner 2026-12-03: an SO amendment that changes a line's spec names the
   linked PO lines first. Every amendment submit (desktop and phone) goes
   through authedFetch, so the ask lives here like so_has_po. */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AUTH_TOKEN_KEY } from "../../../lib/authToken";
import { authedFetch } from "./authed-fetch";
import { registerDialogService, type ConfirmOpts } from "./dialog-service";

const linked409 = (mismatch: boolean) => new Response(JSON.stringify({
  error: "linked_po_lines_affected",
  mismatch,
  message: "m",
  lines: [{
    soItemId: "si-1", itemCode: "JAGER-3S", description: null, poId: "po-1", poNumber: "HC-PO-2612-001",
    poItemId: "poi-1", link: "direct", receivedQty: mismatch ? 1 : 0, grnNumbers: mismatch ? ["HC-GRN-2612-007"] : [], willFollow: !mismatch,
  }],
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

describe("linked_po_lines_affected", () => {
  test("Save anyway replays the amendment with linkedPoConfirmed", async () => {
    answer = true;
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(linked409(true))
      .mockResolvedValueOnce(new Response(JSON.stringify({ amendments: [] }), { status: 201 }));

    await authedFetch("/mfg-sales-orders/HC-SO-2612-001/amendments", {
      method: "POST",
      body: JSON.stringify({ reason: "colour", lines: [{ salesOrderItemId: "si-1", changeType: "CHANGE" }] }),
    });

    expect(asked[0]).toMatchObject({ title: "Received goods will not match", confirmLabel: "Save anyway", danger: true });
    expect(String(asked[0]?.body)).toContain("HC-GRN-2612-007");
    const replay = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(replay).toMatchObject({ reason: "colour", linkedPoConfirmed: true });
  });

  test("a PO line that will follow is named before saving", async () => {
    answer = true;
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(linked409(false))
      .mockResolvedValueOnce(new Response(JSON.stringify({ amendments: [] }), { status: 201 }));
    await authedFetch("/mfg-sales-orders/HC-SO-2612-001/amendments", { method: "POST", body: JSON.stringify({ lines: [] }) });
    expect(asked[0]).toMatchObject({ title: "Purchase order amendment will follow", confirmLabel: "Save" });
    expect(String(asked[0]?.body)).toContain("HC-PO-2612-001");
  });

  test("Cancel submits nothing and says so", async () => {
    answer = false;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(linked409(true));
    await expect(authedFetch("/mfg-sales-orders/HC-SO-2612-001/amendments", {
      method: "POST", body: JSON.stringify({ lines: [] }),
    })).rejects.toThrow(/amendment was not submitted/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
