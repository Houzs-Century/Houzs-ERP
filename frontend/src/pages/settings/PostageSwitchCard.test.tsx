import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ fetch: vi.fn(), senders: vi.fn(), reload: vi.fn(async () => {}), success: vi.fn() }));
vi.mock("../../vendor/scm/lib/authed-fetch", () => ({ authedFetch: h.fetch }));
vi.mock("../../lib/tmsClient", async (original) => ({ ...(await original<typeof import("../../lib/tmsClient")>()), tms: { get: h.senders } }));
vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ user: null, reload: h.reload }) }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: h.success, error: vi.fn() }) }));

import { PostageSwitchCard } from "./PostageSwitchCard";

let now: { on: boolean; changedBy: string | null; changedAt: string | null };
let left: { draftDos: number; lockedSos: number; parcels: number } | Error;
let saveFails: Error | null;
const sender = { name: "Houzs", phone: "0312345678", address: "1 Jalan Contoh", postcode: "50000" };
const saves = () => h.fetch.mock.calls.filter(([, init]) => init).map(([path, init]) => [path, init.method, JSON.parse(init.body)]);

beforeEach(() => {
  for (const mock of [h.fetch, h.senders, h.reload, h.success]) mock.mockReset();
  now = { on: false, changedBy: null, changedAt: null };
  left = { draftDos: 12, lockedSos: 1, parcels: 8 };
  saveFails = null;
  h.senders.mockResolvedValue({ warehouses: [{ warehouseId: "a", sender }, { warehouseId: "b", sender: null }, { warehouseId: "c", sender: null }] });
  h.fetch.mockImplementation(async (path: string, init?: { body: string }) => {
    if (path.endsWith("/still-open")) {
      if (left instanceof Error) throw left;
      return left;
    }
    if (init) {
      if (saveFails) throw saveFails;
      now = { on: JSON.parse(init.body).on, changedBy: "Aina", changedAt: "2027-01-05T01:12:00.000Z" };
    }
    return now;
  });
});
afterEach(cleanup);

async function press() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PostageSwitchCard /></QueryClientProvider>);
  await screen.findByText(/Never turned on|Turned on by/);
  fireEvent.click(screen.getByRole("switch", { name: "Postage by SPX" }));
  return within(screen.getByRole("dialog"));
}

describe("the switch of postage by SPX", () => {
  it("asks first, tells how many warehouses are ready, then turns on for everyone", async () => {
    const dialog = await press();
    await dialog.findByText("1 of 3");
    expect(dialog.getByText("SPX orders cannot be created from the other 2.")).toBeTruthy();
    expect(saves()).toEqual([]);
    fireEvent.click(dialog.getByRole("button", { name: "Turn on" }));
    await screen.findByText("Turned on by Aina, 2027/01/05 09:12");
    expect(saves()).toEqual([["/postage-switch", "PUT", { on: true }]]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it("Cancel changes nothing", async () => {
    const dialog = await press();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saves()).toEqual([]);
  });

  it("can still be turned on when the warehouses cannot be read", async () => {
    h.senders.mockRejectedValue(new Error("down"));
    const dialog = await press();
    await dialog.findByText(/The warehouses could not be checked/);
    expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Turn on" }).disabled).toBe(false);
  });

  it("before turning off it lists what is still open", async () => {
    now = { on: true, changedBy: "Mei", changedAt: "2027-01-05T01:12:00.000Z" };
    const dialog = await press();
    await dialog.findByText("12 postage DOs in draft");
    expect(dialog.getByText("1 SO with stock locked for postage")).toBeTruthy();
    expect(dialog.getByText(/The 8 parcels still go to the customer and their status still updates/)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Turn off" }));
    await screen.findByText("Turned off by Aina, 2027/01/05 09:12");
  });

  it("cannot be turned off while the open ones are not counted", async () => {
    now = { on: true, changedBy: "Mei", changedAt: "2027-01-05T01:12:00.000Z" };
    left = new Error("The count failed.");
    const dialog = await press();
    await dialog.findByText(/The count failed/);
    expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Turn off" }).disabled).toBe(true);
  });

  it("a failed save says so and leaves the switch as it was", async () => {
    saveFails = new Error("Try again later.");
    const dialog = await press();
    fireEvent.click(dialog.getByRole("button", { name: "Turn on" }));
    await dialog.findByText(/Try again later/);
    expect(screen.getByText("Never turned on")).toBeTruthy();
    expect(h.reload).not.toHaveBeenCalled();
  });
});
