import { describe, expect, test, vi } from "vitest";
import { stepUpNeed, withStepUp } from "./stepUp";

const http = (status: number, body: unknown) => Object.assign(new Error("x"), { status, rawBody: JSON.stringify(body) });

describe("stepUpNeed", () => {
  test("reads the server's 428 answer", () => {
    expect(stepUpNeed(http(428, { code: "step_up_required" }))).toBe("password");
    expect(stepUpNeed(http(428, { code: "step_up_required", needs_code: true }))).toBe("code");
  });

  test("anything else is not a step-up request", () => {
    expect(stepUpNeed(http(403, { code: "step_up_required" }))).toBeNull();
    expect(stepUpNeed(http(428, { code: "other" }))).toBeNull();
    expect(stepUpNeed(new Error("network"))).toBeNull();
    expect(stepUpNeed(null)).toBeNull();
  });
});

describe("withStepUp", () => {
  test("sends the admin's password with the change", async () => {
    const ask = vi.fn().mockResolvedValueOnce("my-own-password");
    const send = vi.fn().mockResolvedValue({ ok: true });
    await expect(withStepUp(ask, send)).resolves.toEqual({ ok: true });
    expect(ask.mock.calls[0]![0]).toMatchObject({ inputType: "password" });
    expect(send).toHaveBeenCalledWith({ confirm_password: "my-own-password" });
  });

  test("asks for the 2FA code when the server wants it, then resends", async () => {
    const ask = vi.fn().mockResolvedValueOnce("pw").mockResolvedValueOnce(" 123456 ");
    const send = vi.fn().mockRejectedValueOnce(http(428, { code: "step_up_required", needs_code: true })).mockResolvedValueOnce("done");
    await expect(withStepUp(ask, send)).resolves.toBe("done");
    expect(send).toHaveBeenLastCalledWith({ confirm_password: "pw", confirm_code: "123456" });
  });

  test("cancelling sends nothing", async () => {
    const send = vi.fn();
    await expect(withStepUp(vi.fn().mockResolvedValue(null), send)).resolves.toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  test("a wrong password is passed back to the caller", async () => {
    const err = http(422, { code: "step_up_failed" });
    const send = vi.fn().mockRejectedValue(err);
    await expect(withStepUp(vi.fn().mockResolvedValue("pw"), send)).rejects.toBe(err);
  });
});
