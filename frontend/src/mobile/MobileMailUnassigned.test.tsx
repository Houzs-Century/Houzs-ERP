import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileMailUnassigned } from "./MobileMailUnassigned";

const { get, patch, post, toastError, queryData } = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  toastError: vi.fn(),
  queryData: new Map<string, unknown>(),
}));

vi.mock("../api/client", () => ({ api: { get, patch, post } }));
vi.mock("../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: toastError }) }));
vi.mock("../hooks/useQuery", () => ({
  useQuery: (key: string) => ({ data: queryData.get(key) ?? null, loading: false, error: null, reload: vi.fn() }),
}));

const mount = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

beforeEach(() => {
  queryData.set("/api/mail-center/unassigned", {
    mailboxes: [
      { address: "ops@example.test", addressId: "addr-off", label: "", state: "inactive", threads: 2, unread: 1, lastMessageAt: "" },
      { address: "buying@example.test", addressId: null, label: "", state: "unregistered", threads: 1, unread: 1, lastMessageAt: "" },
    ],
    threads: 3,
    unread: 2,
  });
  queryData.set("/api/mail-center/unassigned/threads", {
    threads: [{ id: "t1", mailboxAddress: "ops@example.test", subject: "Order reply", counterpartyEmail: "supplier@example.test", counterpartyName: "Supplier", lastMessageAt: "", lastSnippet: "see attached", messageCount: 1, unread: true }],
    total: 1,
    hasMore: false,
  });
  get.mockImplementation(async (path: string) => {
    if (path === "/api/mail-center/directory") return { me: null, everyone: [{ userId: 7, name: "Aina", department: "Operation" }] };
    throw new Error("403: You don't have permission to do that.");
  });
  queryData.set("/api/departments", { departments: [{ id: 1, name: "Operation" }] });
  patch.mockResolvedValue({});
  post.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  queryData.clear();
});

describe("Unassigned folder on the phone", () => {
  it("lists the mailboxes with their counts and opens a thread", () => {
    const onOpen = vi.fn();
    mount(<MobileMailUnassigned q="" onOpen={onOpen} />);
    expect(screen.getByText(/Mailbox switched off · 2 threads, 1 unread/)).toBeTruthy();
    fireEvent.click(screen.getByText("Order reply"));
    expect(onOpen).toHaveBeenCalledWith("t1");
  });

  it("switches a mailbox back on and registers an address to a person", async () => {
    mount(<MobileMailUnassigned q="" onOpen={vi.fn()} />);
    fireEvent.click(screen.getByText("Switch back on"));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/mail-center/addresses/addr-off", { active: true }));
    fireEvent.click(screen.getByText("Register mailbox"));
    await screen.findByRole("option", { name: "Aina" });
    fireEvent.change(screen.getByLabelText("Assign buying@example.test to"), { target: { value: "person:7" } });
    fireEvent.click(screen.getByText("Register"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/mail-center/addresses", {
        address: "buying@example.test",
        assignedUserId: 7,
        assignedUserName: "Aina",
      }),
    );
  });

  it("shows the failure when the server refuses", async () => {
    patch.mockRejectedValue(new Error("500: failed"));
    mount(<MobileMailUnassigned q="" onOpen={vi.fn()} />);
    fireEvent.click(screen.getByText("Switch back on"));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("failed"));
  });
});
