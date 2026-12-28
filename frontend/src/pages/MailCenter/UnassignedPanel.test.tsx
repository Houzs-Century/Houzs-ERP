import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnassignedPanel } from "./UnassignedPanel";

const { get, patch, post, navigate, toastError, toastSuccess, queryData } = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  navigate: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  queryData: new Map<string, unknown>(),
}));

vi.mock("../../api/client", () => ({ api: { get, patch, post } }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: toastSuccess, error: toastError }) }));
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate }));
vi.mock("../../hooks/useQuery", () => ({
  useQuery: (key: string) => ({ data: queryData.get(key) ?? null, loading: false, error: null, reload: vi.fn() }),
}));

const OFF = { address: "ops@example.test", addressId: "addr-off", label: "", state: "inactive", threads: 240, unread: 238, lastMessageAt: "" };
const STRAY = { address: "buying@example.test", addressId: null, label: "", state: "unregistered", threads: 14, unread: 14, lastMessageAt: "" };

const mount = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

beforeEach(() => {
  queryData.set("/api/mail-center/unassigned", { mailboxes: [OFF, STRAY], threads: 254, unread: 252 });
  queryData.set("/api/mail-center/unassigned/threads", {
    threads: [{ id: "t1", mailboxAddress: OFF.address, subject: "Order reply", counterpartyEmail: "supplier@example.test", counterpartyName: "Supplier", lastMessageAt: "", lastSnippet: "see attached", messageCount: 1, unread: true }],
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

describe("Unassigned folder", () => {
  it("shows each mailbox with its thread and unread counts", () => {
    mount(<UnassignedPanel q="" onChanged={vi.fn()} />);
    expect(screen.getByText(/Mailbox switched off · 240 threads, 238 unread/)).toBeTruthy();
    expect(screen.getByText(/Not registered as a mailbox · 14 threads, 14 unread/)).toBeTruthy();
  });

  it("switches an inactive mailbox back on through the Mailboxes update endpoint", async () => {
    const onChanged = vi.fn();
    mount(<UnassignedPanel q="" onChanged={onChanged} />);
    fireEvent.click(screen.getByText("Switch back on"));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/mail-center/addresses/addr-off", { active: true }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("registers an unknown address to a department through the Mailboxes create endpoint", async () => {
    mount(<UnassignedPanel q="" onChanged={vi.fn()} />);
    fireEvent.click(screen.getByText("Register mailbox"));
    expect(post).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Assign buying@example.test to"), { target: { value: "dept:Operation" } });
    fireEvent.click(screen.getByText("Register"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/mail-center/addresses", {
        address: "buying@example.test",
        assignedDept: "Operation",
        label: "Operation Team",
      }),
    );
  });

  it("tells the admin when the server refuses", async () => {
    patch.mockRejectedValue(new Error("403: You do not have permission to manage the Mail Center."));
    const onChanged = vi.fn();
    mount(<UnassignedPanel q="" onChanged={onChanged} />);
    fireEvent.click(screen.getByText("Switch back on"));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("You do not have permission to manage the Mail Center."));
    expect(onChanged).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("opens a thread", () => {
    mount(<UnassignedPanel q="" onChanged={vi.fn()} />);
    fireEvent.click(screen.getByText("Order reply"));
    expect(navigate).toHaveBeenCalledWith("/mail-center/t1");
  });
});
