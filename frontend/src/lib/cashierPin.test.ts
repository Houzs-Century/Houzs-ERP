import { describe, expect, it } from "vitest";
import { PIN_CLEARED_FOR_THEM, pinNotice } from "./cashierPin";

describe("pinNotice", () => {
  it("says so only when the server cleared the PIN", () => {
    expect(pinNotice({ pos_pin_cleared: true })).toBe(` ${PIN_CLEARED_FOR_THEM}`);
    expect(pinNotice({ ok: true })).toBe("");
    expect(pinNotice(null)).toBe("");
  });
});
