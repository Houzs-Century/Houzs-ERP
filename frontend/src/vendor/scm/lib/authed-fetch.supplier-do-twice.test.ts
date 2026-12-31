import { beforeEach, expect, test, vi } from "vitest";
import { AUTH_TOKEN_KEY } from "../../../lib/authToken";
import { authedFetch } from "./authed-fetch";
import { registerDialogService, type ConfirmOpts } from "./dialog-service";

const twice = () => new Response(JSON.stringify({
  error: "supplier_do_received_twice",
  message: "This supplier's delivery order number is already on GRN-1 (01/12/2026). Nothing was saved.",
  receipts: ["GRN-1"],
}), { status: 409 });
const asked: ConfirmOpts[] = [];
let answer = true;
const receive = () => authedFetch<{ id: string }>("/grns", { method: "POST", body: JSON.stringify({ deliveryNoteRef: "DO-7" }) });

beforeEach(() => {
  localStorage.setItem(AUTH_TOKEN_KEY, "test-token");
  vi.restoreAllMocks();
  asked.length = 0;
  registerDialogService({ confirm: (o) => { asked.push(o); return Promise.resolve(answer); }, notify: () => Promise.resolve() });
});

test("Receive anyway sends the same receipt again with receiveAnyway", async () => {
  answer = true;
  const sent = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(twice()).mockResolvedValueOnce(new Response(JSON.stringify({ id: "g-2" }), { status: 201 }));
  expect((await receive()).id).toBe("g-2");
  expect(asked[0]).toMatchObject({ title: "Supplier DO No. already received", confirmLabel: "Receive anyway" });
  expect(asked[0]?.body).toContain("GRN-1 (01/12/2026)");
  expect(JSON.parse(String(sent.mock.calls[1]?.[1]?.body))).toEqual({ deliveryNoteRef: "DO-7", receiveAnyway: true });
});

test("going back saves nothing and names the receipt", async () => {
  answer = false;
  const sent = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(twice());
  await expect(receive()).rejects.toThrow(/already on GRN-1/);
  expect(sent).toHaveBeenCalledTimes(1);
});
