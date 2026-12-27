import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const get = vi.fn();
const post = vi.fn();
vi.mock("../api/client", () => ({ api: { get: (p: string) => get(p), post: (p: string) => post(p) } }));
vi.mock("../hooks/useDialog", () => ({ useDialog: () => ({ confirm: async () => true }) }));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));

import { AccountRemovalSection } from "./AccountRemovalSection";
import { MobileAccountRemoval } from "../mobile/MobileAccountRemoval";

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
    fireEvent.click(screen.getByRole("button", { name: "Request account removal" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Request sent on"));
    expect(post).toHaveBeenCalledWith("/api/it-support/account-removal");
  });

  it("shows a failure and keeps the button", async () => {
    get.mockResolvedValue({ sentAt: null });
    post.mockRejectedValue(new Error("IT Support did not answer."));
    render(<Item />);
    fireEvent.click(screen.getByRole("button", { name: "Request account removal" }));
    expect((await screen.findByRole("alert")).textContent).toContain("was not sent");
    expect(screen.getByRole("button", { name: "Request account removal" })).toBeTruthy();
  });
});
