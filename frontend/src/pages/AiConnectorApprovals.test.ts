import { describe, expect, it } from "vitest";
import { minutesLeft } from "./AiConnectorApprovals";

describe("AI approval list", () => {
  it("counts the minutes left and never below zero", () => {
    const now = Date.parse("2026-12-14T02:00:00Z");
    expect(minutesLeft("2026-12-14T02:09:30Z", now)).toBe(10);
    expect(minutesLeft("2026-12-14T01:59:00Z", now)).toBe(0);
    expect(minutesLeft("not a date", now)).toBe(0);
  });
});
