import { describe, expect, it } from "vitest";
import { leaveAloneLabel } from "./dialogWords";
import { relativeTime } from "./utils";

describe("the button that leaves a question alone", () => {
  it("does not say Cancel when the question is about cancelling", () => {
    expect(leaveAloneLabel("Cancel the invitation for a@example.test?")).toBe("Go back");
    expect(leaveAloneLabel("Cancel SO 1?")).toBe("Go back");
  });
  it("says Cancel for other questions", () => {
    expect(leaveAloneLabel("Delete this photo?")).toBe("Cancel");
    expect(leaveAloneLabel("Cancelled orders are hidden. Show them?")).toBe("Cancel");
    expect(leaveAloneLabel(undefined)).toBe("Cancel");
  });
});

describe("a moment still to come", () => {
  const ahead = (ms: number) => relativeTime(new Date(Date.now() + ms).toISOString());
  const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  it("is not called just now", () => {
    expect(ahead(30 * MIN + 5_000)).toMatch(/^in (30|31)m$/);
    expect(ahead(5 * HOUR + 5 * MIN)).toBe("in 5h");
    expect(ahead(3 * DAY + HOUR)).toBe("in 3d");
    expect(ahead(14 * DAY)).toMatch(/\d{4}|\d{2}/);
    expect(ahead(14 * DAY)).not.toMatch(/just now|ago/);
  });
  it("allows for a clock that is a few seconds off", () => {
    expect(ahead(20_000)).toBe("just now");
  });
});
