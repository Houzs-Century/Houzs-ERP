import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Meeting, Person, Room } from "../../lib/meetings";
import { MeetingDetail } from "./MeetingsDialogs";

const ATTENDEE_COUNT = 30;
const attendeeKeys = Array.from({ length: ATTENDEE_COUNT }, (_, index) => `p${index}`);
const people = new Map<string, Person>(
  ["org", ...attendeeKeys].map((key, index) => [key, { key, name: `Person ${index}`, email: null, company: "Houzs Century Sdn Bhd", department: "Sales and Marketing Department" }]),
);
const room = { id: 1, name: "Board Room", floor: "Level 3", seats: 12 } as unknown as Room;
const meeting = {
  id: 1, title: "Quarterly planning review", start: "2026-12-03T10:00:00", end: "2026-12-03T11:00:00", roomId: 1,
  organizer: "org", bookedBy: "org", attendees: attendeeKeys, notes: "", video: { type: "meet", url: "https://meet.google.com/abc-defg-hij" },
  reminders: null, status: "scheduled", startedAt: null, endedAt: null,
} as unknown as Meeting;
const noop = (): void => undefined;
const originalViewport = { width: window.innerWidth, height: window.innerHeight };

function renderDetailAt(viewportWidthPx: number, viewportHeightPx: number, clickYPx: number): HTMLElement {
  window.innerWidth = viewportWidthPx;
  window.innerHeight = viewportHeightPx;
  render(<MeetingDetail m={meeting} rooms={[room]} people={people} me="p3" x={300} y={clickYPx} color="#3b82f6" history={null} files={[]}
    canChange busy={false} onClose={noop} onEdit={noop} onCancel={noop} onStart={noop} onEnd={noop} onFile={noop} />);
  return screen.getByRole("dialog", { name: "Meeting details" });
}

afterEach(() => {
  cleanup();
  window.innerWidth = originalViewport.width;
  window.innerHeight = originalViewport.height;
});

describe("MeetingDetail with a long attendee list", () => {
  it("keeps the title, Meet button and organiser pinned and scrolls only the attendees", () => {
    const dialog = renderDetailAt(1280, 800, 700);
    const attendeeScroller = screen.getByText("Person 29").closest(".overflow-y-auto");
    expect(attendeeScroller).not.toBeNull();
    expect(attendeeScroller?.contains(screen.getByText("Quarterly planning review"))).toBe(false);
    expect(attendeeScroller?.contains(screen.getByRole("link", { name: "Join Google Meet" }))).toBe(false);
    expect(attendeeScroller?.contains(screen.getByText(/^Booked by/))).toBe(false);
    expect(dialog.contains(attendeeScroller)).toBe(true);
  });

  it("opened from a click near the bottom of a desktop window, the card ends inside the viewport", () => {
    const dialog = renderDetailAt(1280, 800, 700);
    expect(dialog.style.top).toBe("318px");
    expect(dialog.style.maxHeight).toBe("min(85vh, calc(100vh - 330px))");
  });

  it("on a phone the card docks to the bottom and is capped at 85dvh by its class", () => {
    const dialog = renderDetailAt(375, 812, 600);
    expect(dialog.style.bottom).toBe("0px");
    expect(dialog.style.maxHeight).toBe("");
    expect(dialog.className).toContain("max-h-[85dvh]");
  });

  it("shows each attendee's full company and department", () => {
    renderDetailAt(1280, 800, 700);
    expect(screen.getAllByText("· Houzs Century Sdn Bhd · Sales and Marketing Department")).toHaveLength(ATTENDEE_COUNT + 1);
  });
});
