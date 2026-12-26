import { describe, expect, it } from "vitest";
import { boothCashierWords } from "./boothCashierNotice";

const entry = { id: 4, code: "C04", name: "Booth Person", company: "2990", same: "name" as const };

describe("the booth cashier notice after an account is switched off", () => {
  it("says which entry is still on and offers to open it", () => {
    const w = boothCashierWords([{ ok: true }, { booth_cashiers: [entry] }], true);
    expect(w?.message).toContain("C04 Booth Person (2990): same name, check it is the same person");
    expect(w?.openId).toBe(4);
  });

  it("sends a person without POS Admin to a POS admin", () => {
    const w = boothCashierWords([{ booth_cashiers: [entry] }], false);
    expect(w?.openId).toBeNull();
    expect(w?.message).toContain("Ask a POS admin");
  });

  it("speaks up when the list could not be checked, and is silent when nothing is on", () => {
    expect(boothCashierWords([{ booth_cashiers_unchecked: true }], true)?.message).toContain("could not be checked");
    expect(boothCashierWords([{ ok: true }], true)).toBeNull();
  });
});
