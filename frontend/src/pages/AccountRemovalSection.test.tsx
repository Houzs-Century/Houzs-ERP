import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const get = vi.fn();
const post = vi.fn();
vi.mock("../api/client", () => ({ api: { get: (p: string) => get(p), post: (p: string) => post(p) } }));
import { ACCOUNT_REMOVAL_TEXT } from "../lib/accountRemoval";
import { AccountRemovalSection } from "./AccountRemovalSection";
import { MobileAccountRemoval } from "../mobile/MobileAccountRemoval";

const ask = () => {
  fireEvent.click(screen.getByRole("button", { name: "Request account removal" }));
  fireEvent.click(screen.getByRole("button", { name: "Send request" }));
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe.each([
  ["desktop", AccountRemovalSection],
  ["phone", MobileAccountRemoval],
])("request account removal, %s", (_name, Item) => {
  it("sends once confirmed, then shows when it was sent", async () => {
    get.mockResolvedValue({ sentAt: null });
    post.mockResolvedValue({ sentAt: "2026-12-27T01:00:00.000Z" });
    render(<Item />);
    ask();
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Request sent on"));
    expect(post).toHaveBeenCalledWith("/api/it-support/account-removal");
    expect(screen.getByRole("dialog", { name: "Request sent" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows a failure and keeps the button", async () => {
    get.mockResolvedValue({ sentAt: null });
    post.mockRejectedValue(new Error("IT Support did not answer."));
    render(<Item />);
    ask();
    expect((await screen.findByRole("alert")).textContent).toContain("was not sent");
    expect(screen.getByRole("button", { name: "Request account removal" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says what happens to records before sending, and Keep my account or Escape sends nothing", async () => {
    get.mockResolvedValue({ sentAt: null });
    render(<Item />);
    const open = () => fireEvent.click(screen.getByRole("button", { name: "Request account removal" }));
    open();
    const dialog = screen.getByRole("dialog");
    for (const line of ACCOUNT_REMOVAL_TEXT.split("\n\n")) expect(dialog.textContent).toContain(line);
    fireEvent.click(screen.getByRole("button", { name: "Keep my account" }));
    open();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });
});
