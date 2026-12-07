import { describe, expect, test } from "vitest";
import { siPaymentMethods } from "./si-payment-methods";

describe("the mobile invoice payment sheet's methods", () => {
  test("Voucher only for a company that offers it; the others always", () => {
    expect(siPaymentMethods(false).map((m) => m.value)).toEqual(["merchant", "transfer", "installment", "cash"]);
    expect(siPaymentMethods(true)).toContainEqual({ value: "voucher", label: "Voucher" });
    expect(siPaymentMethods(true)).toHaveLength(5);
  });
});
