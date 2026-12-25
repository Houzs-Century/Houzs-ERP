import { describe, expect, it } from "vitest";
import { valueText } from "../../../shared/src/lib/ai-approval-words";

describe("opening hours and weekdays on a card", () => {
  it("reads an hour of the day as a clock time", () => {
    for (const field of ["openFrom", "open_from"]) expect(valueText(field, "7")).toBe("07:00");
    expect(valueText("openTo", "23")).toBe("23:00");
    expect(valueText("Rows > openTo", "24")).toBe("24:00");
  });

  it("names the weekdays, Sunday being 0 on both screens that send them", () => {
    expect(valueText("days", "[1,2,5]")).toBe("Mon, Tue, Fri");
    expect(valueText("weekdays", "[0,6]")).toBe("Sat, Sun");
    expect(valueText("open_days", "[]")).toBe("(none)");
  });

  it("leaves a count of days and an unknown number alone", () => {
    expect(valueText("days", "3")).toBe("3");
    expect(valueText("days", "[7]")).toBe("7");
    expect(valueText("advance_days", "90")).toBe("90");
  });
});
