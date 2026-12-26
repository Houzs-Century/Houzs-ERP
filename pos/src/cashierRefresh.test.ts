import { beforeEach, describe, expect, test, vi } from "vitest";
import type { DeviceState } from "./types";

const mocks = vi.hoisted(() => ({ cashiers: vi.fn(), load: vi.fn(), save: vi.fn() }));
vi.mock("./api", () => ({ deviceApi: { cashiers: mocks.cashiers } }));
vi.mock("./deviceStore", () => ({ loadDeviceState: mocks.load, saveDeviceState: mocks.save }));

import { refreshCashiers } from "./cashierRefresh";

const state = { token: "t", bundle: { cashiers: [{ id: 1, pin_hash: "old" }], cashiers_stamp: "a", items: [1] } } as unknown as DeviceState;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.load.mockResolvedValue(state);
  mocks.cashiers.mockResolvedValue({ cashiers: [{ id: 1, pin_hash: "new" }], cashiers_stamp: "b" });
});

describe("cashier list on a till", () => {
  test("a changed stamp brings the new list and keeps the catalogue", async () => {
    const next = await refreshCashiers(state, "b");
    expect(next?.bundle.cashiers[0]?.pin_hash).toBe("new");
    expect(next?.bundle.cashiers_stamp).toBe("b");
    expect(next?.bundle.items).toEqual(state.bundle.items);
    expect(mocks.save).toHaveBeenCalledWith(next);
  });

  test("the same stamp, or none from the server, asks for nothing", async () => {
    expect(await refreshCashiers(state, "a")).toBeNull();
    expect(await refreshCashiers(state, null)).toBeNull();
    expect(mocks.cashiers).not.toHaveBeenCalled();
  });

  test("a failed fetch leaves the saved list as it was", async () => {
    mocks.cashiers.mockRejectedValue(new Error("Failed to fetch"));
    await expect(refreshCashiers(state, "b")).rejects.toThrow();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
