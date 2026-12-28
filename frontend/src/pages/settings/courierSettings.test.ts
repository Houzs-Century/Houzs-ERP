import { afterEach, describe, expect, it, vi } from "vitest";

const { get, put } = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("../../lib/tmsClient", async (original) => ({ ...(await original<typeof import("../../lib/tmsClient")>()), tms: { get, put } }));

import { TmsError } from "../../lib/tmsClient";
import {
  ChangedMeanwhile, formOf, formProblems, readMinutes, saveRetryMinutes, saveWarehouse, type WarehouseCourierSettings,
} from "./courierSettings";

const PG: WarehouseCourierSettings = {
  warehouseId: "8a2b4c6d-0000-4000-8000-000000000003", code: "PG", name: "Penang", isActive: true,
  sender: { name: "Houzs Penang", phone: "0412345678", address: "1 Jalan Contoh", postcode: "11900" },
  deliveryMan: { name: "Ali", phone: "0123456789" }, updatedAt: "2026-12-23T03:15:00.000Z",
};

afterEach(() => {
  get.mockReset();
  put.mockReset();
});

describe("readMinutes", () => {
  it.each([["30", 30], [" 60 ", 60], ["1440", 1440], ["29", null], ["1441", null], ["60.5", null], ["", null], ["1e2", null], ["-60", null]])("%s", (text, minutes) => {
    expect(readMinutes(text)).toBe(minutes);
  });
});

describe("formProblems", () => {
  it("accepts a sender without a delivery man", () => {
    expect(formProblems(formOf({ ...PG, deliveryMan: null }))).toEqual({});
  });

  it("names every missing sender field and a postcode that is not 5 digits", () => {
    expect(Object.keys(formProblems(formOf({ ...PG, sender: null, deliveryMan: null })))).toEqual(["senderName", "senderPhone", "senderAddress", "senderPostcode"]);
    expect(formProblems({ ...formOf(PG), senderPostcode: "1190" })).toEqual({ senderPostcode: "The postcode must be 5 digits." });
  });

  it("says when a detail is too long instead of cutting it", () => {
    expect(formProblems({ ...formOf(PG), senderAddress: "a".repeat(256) })).toEqual({});
    expect(formProblems({ ...formOf(PG), senderAddress: "a".repeat(270) })).toEqual({ senderAddress: "Use at most 256 characters. This has 270." });
  });

  it("wants the delivery man's name and phone together", () => {
    expect(Object.keys(formProblems({ ...formOf(PG), deliveryManName: " " }))).toEqual(["deliveryManName"]);
    expect(Object.keys(formProblems({ ...formOf(PG), deliveryManPhone: "" }))).toEqual(["deliveryManPhone"]);
  });
});

describe("a save whose first read gets no answer", () => {
  it.each([
    ["company", () => saveRetryMinutes({ bookingRetryMinutes: 60, updatedAt: null }, 90)],
    ["warehouse", () => saveWarehouse(PG, { ...formOf(PG), senderPostcode: "11950" })],
  ])("%s: is known not to have saved", async (_what, save) => {
    get.mockRejectedValue(new TmsError("Network error.", { status: null, code: null, transient: true }));
    await expect(save()).rejects.toMatchObject({ transient: false, message: expect.stringContaining("before anything was sent") });
    expect(put).not.toHaveBeenCalled();
  });
});

describe("saveRetryMinutes", () => {
  const opened = { bookingRetryMinutes: 60, updatedAt: null };

  it("sends back the newest value of every field it does not know", async () => {
    get.mockResolvedValue({ bookingRetryMinutes: 60, statusCheckMinutes: 15, updatedAt: "2026-12-28T01:00:00.000Z" });
    put.mockResolvedValue({ bookingRetryMinutes: 90 });
    await saveRetryMinutes(opened, 90);
    expect(put).toHaveBeenCalledWith("/settings/company", { bookingRetryMinutes: 90, statusCheckMinutes: 15 });
  });

  it("does not save over a time somebody else set", async () => {
    get.mockResolvedValue({ bookingRetryMinutes: 120, updatedAt: "2026-12-28T01:00:00.000Z" });
    await expect(saveRetryMinutes(opened, 90)).rejects.toBeInstanceOf(ChangedMeanwhile);
    expect(put).not.toHaveBeenCalled();
  });
});

describe("saveWarehouse", () => {
  it("saves trimmed details, with null for no delivery man", async () => {
    get.mockResolvedValue({ warehouses: [PG] });
    put.mockResolvedValue(PG);
    await saveWarehouse(PG, { ...formOf(PG), senderName: " Houzs PG ", deliveryManName: "", deliveryManPhone: "" });
    expect(put).toHaveBeenCalledWith(`/settings/warehouses/${PG.warehouseId}`, {
      sender: { name: "Houzs PG", phone: "0412345678", address: "1 Jalan Contoh", postcode: "11900" }, deliveryMan: null,
    });
  });

  it("does not save over somebody else's change, and hands back what is saved now", async () => {
    const latest = { ...PG, deliveryMan: { name: "Siti", phone: "0198765432" } };
    get.mockResolvedValue({ warehouses: [latest] });
    await expect(saveWarehouse(PG, { ...formOf(PG), senderPostcode: "11950" })).rejects.toMatchObject({ latest });
    expect(put).not.toHaveBeenCalled();
  });

  it("counts as saved when an earlier save that got no answer went through", async () => {
    const latest = { ...PG, sender: { ...PG.sender!, postcode: "11950" } };
    get.mockResolvedValue({ warehouses: [latest] });
    await expect(saveWarehouse(PG, { ...formOf(PG), senderPostcode: "11950" })).resolves.toBe(latest);
    expect(put).not.toHaveBeenCalled();
  });

  it("refuses a warehouse that left the list", async () => {
    get.mockResolvedValue({ warehouses: [] });
    await expect(saveWarehouse(PG, formOf(PG))).rejects.toThrow("no longer in the list");
  });
});
