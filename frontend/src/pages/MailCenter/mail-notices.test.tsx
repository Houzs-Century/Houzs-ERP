import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MailNoticeBar } from "./mail-notices";
import { useMailVisibility } from "./mail-sidebar";

vi.mock("./mail-sidebar", () => ({ useMailVisibility: vi.fn() }));

const show = (waitingForLimit: number, inboundStopped: { since: string; told: boolean } | null) => {
  vi.mocked(useMailVisibility).mockReturnValue({ level: "personal", manage: false, myAddress: null, mailboxes: [], sendFrom: [], notices: { waitingForLimit, inboundStopped } });
  return render(<MailNoticeBar className="" />);
};

afterEach(() => vi.useRealTimers());

describe("MailNoticeBar", () => {
  it("shows nothing when mail is fine", () => {
    const { container } = show(0, null);
    expect(container).toBeEmptyDOMElement();
  });

  it("counts the emails waiting for the limit", () => {
    show(3, null);
    expect(screen.getByText("The company's email limit is used up. 3 emails are waiting and go out by themselves when it starts again.")).toBeInTheDocument();
  });

  it("gives the time in Malaysia and says IT was told only when it was", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-25T10:00:00Z"));
    show(0, { since: "2026-12-25T08:05:00Z", told: true });
    expect(screen.getByText("New emails have not come in since 16:05. IT has been told.")).toBeInTheDocument();
  });

  it("adds the date for an older stop", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-25T10:00:00Z"));
    show(0, { since: "2026-12-23T08:05:00Z", told: false });
    expect(screen.getByText(/^New emails have not come in since .*23.* 16:05\.$/)).toBeInTheDocument();
  });
});
