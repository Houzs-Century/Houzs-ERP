import { describe, expect, test, vi } from "vitest";
import type { DeviceState } from "./types";

const mocks = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("./db", () => ({ idb: { get: mocks.get, put: mocks.put }, storageEstimate: vi.fn() }));
vi.mock("./api", () => ({ deviceApi: {}, erpReachable: vi.fn() }));
vi.mock("./pwa", () => ({ APP_VERSION: "test" }));

import { saveLastSync } from "./deviceStore";

describe("the time of the last send", () => {
  test("keeps a cashier list that arrived while the sales were being sent", async () => {
    mocks.get.mockResolvedValue({ token: "t", bundle: { cashiers_stamp: "new" } } as unknown as DeviceState);
    const next = await saveLastSync("t", "2026-01-01T00:00:00Z");
    expect(next?.bundle.cashiers_stamp).toBe("new");
    expect(next?.last_sync_at).toBe("2026-01-01T00:00:00Z");
  });

  test("writes nothing over a device that has been set up again", async () => {
    mocks.put.mockClear();
    mocks.get.mockResolvedValue({ token: "other" } as unknown as DeviceState);
    expect(await saveLastSync("t", "2026-01-01T00:00:00Z")).toBeNull();
    expect(mocks.put).not.toHaveBeenCalled();
  });
});
