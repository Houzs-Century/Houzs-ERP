import { afterEach, describe, expect, test, vi } from "vitest";
import { posSettingsDefaults } from "@shared/pos-settings";
import { adminApi } from "./api";
import { managerCashier, managerLogin, managerVerifyCode, provisionalState } from "./manager";

describe("manager sign-in", () => {
  const ctx = { user: { id: 7, name: "Ummu" }, company: { id: 1, name: "HOUZS CENTURY SDN BHD", registration_no: "", address: "", phone: "" }, settings: posSettingsDefaults() };
  test("an ERP account becomes a supervisor tile with no PIN and no discount cap", () => {
    const c = managerCashier({ token: "t", user: ctx.user });
    expect(c).toMatchObject({ id: -7, code: "ERP", name: "Ummu", role: "SUPERVISOR", pin_hash: "", max_discount_pct: 100 });
  });
  test("the provisional state has no token, no terminal, no items, and is never a real device", () => {
    const s = provisionalState(ctx);
    expect(s.token).toBe("");
    expect(s.provisional).toBe(true);
    expect(s.bundle.terminal.code).toBe("--");
    expect(s.bundle.items).toEqual([]);
    expect(s.bundle.cashiers).toEqual([]);
    expect(s.bundle.company.name).toBe("HOUZS CENTURY SDN BHD");
    expect(s.test_mode).toBe(false);
  });
});

describe("a manager who has to choose a new password", () => {
  afterEach(() => vi.restoreAllMocks());

  test("is told where to do it, and no session is kept on the till", async () => {
    vi.spyOn(adminApi, "login").mockResolvedValue({ token: "t1", password_change_required: true });
    const get = vi.spyOn(adminApi, "get");
    const logout = vi.spyOn(adminApi, "logout").mockResolvedValue(null);
    await expect(managerLogin("a@example.test", "pw", true)).rejects.toThrow(/Choose a new password first: sign in to Houzs ERP on a phone or computer/);
    expect(get).not.toHaveBeenCalled();
    expect(logout).toHaveBeenCalledWith("t1");
  });
});

describe("two-step sign-in on the till", () => {
  afterEach(() => vi.restoreAllMocks());

  test("asks for the code and opens nothing until the server has accepted it", async () => {
    vi.spyOn(adminApi, "login").mockResolvedValue({ totp_required: true, challenge: "c1" });
    const get = vi.spyOn(adminApi, "get");
    await expect(managerLogin("a@example.test", "pw", false)).resolves.toEqual({ kind: "code", challenge: "c1" });
    expect(get).not.toHaveBeenCalled();
  });

  test("the accepted code signs the manager in", async () => {
    const user = { id: 7, name: "Manager" };
    const totp = vi.spyOn(adminApi, "totp").mockResolvedValue({ token: "t2" });
    vi.spyOn(adminApi, "get").mockResolvedValue({ user });
    const r = await managerVerifyCode("c1", " 123456 ", false, "a@example.test");
    expect(totp).toHaveBeenCalledWith("c1", "123456");
    expect(r).toMatchObject({ kind: "ok", manager: { token: "t2", user } });
  });
});
