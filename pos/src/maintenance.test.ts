import { afterEach, describe, expect, test, vi } from "vitest";
import { deviceApi, erpReachable } from "./api";
import { erpUnderMaintenance, onMaintenance } from "./maintenance";

const answers = (response: () => Response | Promise<Response>) => vi.stubGlobal("fetch", async () => response());
const closed = () => Response.json({ error: "The system is under maintenance.", code: "SYSTEM_UPGRADE" }, { status: 503, headers: { "X-System-Upgrade": "closed" } });
const open = () => Response.json({ ok: true, at: "2030-01-15T02:00:00.000Z" });

afterEach(() => { vi.unstubAllGlobals(); });

describe("the till while the ERP is under maintenance", () => {
  test("it goes offline and says why; the next good answer takes the strip away", async () => {
    const told = vi.fn();
    const stop = onMaintenance(told);
    answers(closed);
    expect(await erpReachable()).toBe(false);
    expect(erpUnderMaintenance()).toBe(true);
    answers(open);
    expect(await erpReachable()).toBe(true);
    expect(erpUnderMaintenance()).toBe(false);
    expect(told).toHaveBeenCalledTimes(2);
    stop();
  });

  test("bills sent as it closes are refused whole, so they stay on the device", async () => {
    answers(closed);
    await expect(deviceApi.salesBatch("made-up", { sales: [] })).rejects.toMatchObject({ status: 503 });
    expect(erpUnderMaintenance()).toBe(true);
  });

  test("no network, or a hotspot's own page, says nothing about maintenance", async () => {
    answers(() => Promise.reject(new Error("Failed to fetch")));
    await erpReachable();
    expect(erpUnderMaintenance()).toBe(true);
    answers(() => new Response("<html>Sign in to the WiFi</html>", { headers: { "Content-Type": "text/html" } }));
    await erpReachable();
    expect(erpUnderMaintenance()).toBe(true);
    answers(open);
    await erpReachable();
    expect(erpUnderMaintenance()).toBe(false);
  });
});
