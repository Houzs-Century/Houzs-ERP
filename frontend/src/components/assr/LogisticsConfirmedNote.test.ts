import { describe, expect, it } from "vitest";
import { logisticsConfirmedText } from "./LogisticsConfirmedNote";

describe("logisticsConfirmedText", () => {
  it("says Delivered once the leg is delivered, over the confirmed date (owner 2026-12-07)", () => {
    expect(logisticsConfirmedText("2026-11-27", "2026-12-05", "2026-12-07")).toMatch(/^Delivered /);
  });

  it("shows the confirmed date before delivery", () => {
    expect(logisticsConfirmedText("2026-11-27", "2026-12-05", null)).toMatch(/^Logistics confirmed /);
  });

  it("waits in Pending Schedule while only Service's date is set", () => {
    expect(logisticsConfirmedText("2026-11-27", null, null)).toContain("Pending Schedule");
  });
});
