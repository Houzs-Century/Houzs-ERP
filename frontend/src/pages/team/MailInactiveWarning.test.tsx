import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { MailInactiveWarning } from "./MailInactiveWarning";
import type { UnassignedMailbox } from "../MailCenter/mail-unassigned";

const box = (over: Partial<UnassignedMailbox>): UnassignedMailbox => ({
  address: "ops@example.test",
  addressId: "addr-off",
  label: "",
  state: "inactive",
  threads: 240,
  unread: 238,
  lastMessageAt: "",
  ...over,
});

afterEach(cleanup);

describe("inactive mailboxes that still hold mail", () => {
  it("names the mailbox with its thread and unread counts", () => {
    render(<MemoryRouter><MailInactiveWarning mailboxes={[box({})]} /></MemoryRouter>);
    expect(screen.getByRole("alert").textContent).toContain("ops@example.test: 240 threads, 238 unread");
  });

  it("counts mail at addresses that are not a mailbox", () => {
    render(<MemoryRouter><MailInactiveWarning mailboxes={[box({ address: "buying@example.test", addressId: null, state: "unregistered", threads: 14 })]} /></MemoryRouter>);
    expect(screen.getByRole("alert").textContent).toContain("1 address that is not a mailbox also received mail (14 threads)");
  });

  it("stays away when nothing is held", () => {
    const { container } = render(<MemoryRouter><MailInactiveWarning mailboxes={[]} /></MemoryRouter>);
    expect(container.textContent).toBe("");
  });
});
