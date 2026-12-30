import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { AUTH_TOKEN_KEY } from "../../../lib/authToken";
import { authedFetch } from "./authed-fetch";

const at = (address1: string) => ({ name: "Tan Mei Ling", phone: "+60123456789", address1, address2: null, city: "Puchong", postcode: "47100", state: "Selangor" });
const parcel = (n: number) => ({ doId: `do-${n}`, doNumber: `HC-DO-${n}`, otherSos: ["HC-SO-044"], keep: at("12 Jalan SS2"), move: at("8 Jalan Kenari") });
const bodies: Array<Record<string, unknown>> = [];
let parcels = [parcel(1)];

beforeEach(() => {
  bodies.length = 0;
  parcels = [parcel(1)];
  localStorage.setItem(AUTH_TOKEN_KEY, "test-token");
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    bodies.push(body);
    return body.parcelAddress
      ? new Response(JSON.stringify({ ok: true }), { status: 200 })
      : new Response(JSON.stringify({ error: "parcel_address_choice", message: "x", docNo: "HC-SO-045", parcels }), { status: 409 });
  }));
});

const save = () => authedFetch("/mfg-sales-orders/HC-SO-045", { method: "PATCH", body: JSON.stringify({ address1: "8 Jalan Kenari" }) });
const click = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };

test("nothing is picked at first; the pick goes with the second try", async () => {
  const done = save();
  const button = await screen.findByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByText("The goods of HC-SO-044 go there too.")).toBeTruthy();
  await click(screen.getByLabelText(/Send it to the new address of HC-SO-045/));
  await click(button);
  await done;
  expect(bodies[1]).toMatchObject({ address1: "8 Jalan Kenari", parcelAddress: { "do-1": "move" } });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("Back to editing saves nothing", async () => {
  const done = save().catch((e: unknown) => e as Error);
  await click(await screen.findByRole("button", { name: "Back to editing" }));
  expect((await done as Error).message).toContain("was not saved");
  expect(bodies).toHaveLength(1);
});

test("two parcels are asked one after the other and answered together", async () => {
  parcels = [parcel(1), parcel(2)];
  const done = save();
  await screen.findByText("HC-DO-1");
  await click(screen.getByLabelText(/Keep the parcel's address/));
  await click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("HC-DO-2");
  await click(screen.getByLabelText(/Send it to the new address/));
  await click(screen.getByRole("button", { name: "Save" }));
  await done;
  expect(bodies[1]!.parcelAddress).toEqual({ "do-1": "keep", "do-2": "move" });
});
