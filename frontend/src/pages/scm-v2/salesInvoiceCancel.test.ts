import { describe, expect, it } from "vitest";
import { siHeroLabel } from "./salesInvoiceCancel";

describe("a cancelled sales invoice", () => {
  it("does not read Paid in full though its receipts stay on the row", () => {
    expect(siHeroLabel("CANCELLED", 0)).toBe("Cancelled");
    expect(siHeroLabel("SENT", 0)).toBe("Paid in full");
    expect(siHeroLabel("SENT", 100)).toBe("Outstanding");
  });
});
