import { beforeEach, describe, expect, it } from "vitest";
import { devicePassFor, rememberDevice } from "./devicePass";
import { PIN_CLEARED_FOR_THEM, pinNotice } from "../lib/cashierPin";

beforeEach(() => localStorage.clear());

describe("a device that signed in", () => {
  it("is remembered for each address it was used with", () => {
    rememberDevice({ device: { email: "a@x.test", pass: "p1" } });
    rememberDevice({ device: { email: "b@x.test", pass: "p2" } });
    rememberDevice({ device: null });
    expect([devicePassFor(" A@x.test "), devicePassFor("b@x.test"), devicePassFor("c@x.test")]).toEqual(["p1", "p2", undefined]);
  });
});

describe("a cleared cashier PIN", () => {
  it("is said to whoever set the password", () => {
    expect(pinNotice({ pos_pin_cleared: true })).toBe(` ${PIN_CLEARED_FOR_THEM}`);
    expect(pinNotice({ ok: true })).toBe("");
  });
});
