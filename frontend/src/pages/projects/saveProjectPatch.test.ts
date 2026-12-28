import { beforeEach, describe, expect, test, vi } from "vitest";

const patch = vi.fn();
vi.mock("../../api/client", () => ({ api: { patch: (...a: unknown[]) => patch(...a) } }));

import { saveProjectPatch } from "./saveProjectPatch";

const toast = { success: vi.fn(), error: vi.fn() };
const reload = vi.fn();
beforeEach(() => vi.clearAllMocks());

describe("saveProjectPatch", () => {
  test("a failed save says why, does not throw, and reloads what the server holds", async () => {
    patch.mockRejectedValue(new Error("Something went wrong processing that request."));
    await expect(saveProjectPatch(7, { start_date: "2027-03-10" }, toast, reload)).resolves.toBeUndefined();
    expect(patch).toHaveBeenCalledWith("/api/projects/7", { start_date: "2027-03-10" });
    expect(toast.error).toHaveBeenCalledWith("Not saved: Something went wrong processing that request.");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test("a save that moved tasks says how many", async () => {
    patch.mockResolvedValue({ shifted_tasks: 2, delta_days: -1 });
    await saveProjectPatch(7, {}, toast, reload);
    expect(toast.success).toHaveBeenCalledWith("Shifted 2 tasks 1 day back");
    expect(toast.error).not.toHaveBeenCalled();
  });

  test("an ordinary save is silent", async () => {
    patch.mockResolvedValue({ shifted_tasks: 0 });
    await saveProjectPatch(7, {}, toast, reload);
    expect(toast.success).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
