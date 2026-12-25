import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MailboxAliases } from "./MailboxAliases";

const { post, del, toastError, reload, rows } = vi.hoisted(() => ({
  post: vi.fn(),
  del: vi.fn(),
  toastError: vi.fn(),
  reload: vi.fn(),
  rows: { current: [] as unknown[] },
}));

vi.mock("../../api/client", () => ({ api: { get: vi.fn(), post, del } }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: toastError }) }));
vi.mock("../../hooks/useQuery", () => ({
  useQuery: () => ({ data: rows.current, loading: false, error: null, reload }),
}));

beforeEach(() => {
  rows.current = [
    { id: "al-1", addressId: "addr-ops", alias: "buying@example.test", createdAt: "" },
    { id: "al-2", addressId: "addr-sales", alias: "quotes@example.test", createdAt: "" },
  ];
  post.mockResolvedValue({});
  del.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("alias addresses of a mailbox", () => {
  it("lists only this mailbox's aliases", () => {
    render(<MailboxAliases addressId="addr-ops" mailbox="ops@example.test" onChanged={vi.fn()} />);
    expect(screen.getByText("buying@example.test")).toBeTruthy();
    expect(screen.queryByText("quotes@example.test")).toBeNull();
  });

  it("adds an alias, completing a bare name with the mailbox's domain", async () => {
    const onChanged = vi.fn();
    render(<MailboxAliases addressId="addr-ops" mailbox="ops@example.test" onChanged={onChanged} />);
    fireEvent.change(screen.getByLabelText("Alias address"), { target: { value: "Orders" } });
    fireEvent.click(screen.getByText("Add alias"));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/mail-center/addresses/addr-ops/aliases", { alias: "orders@example.test" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(reload).toHaveBeenCalled();
  });

  it("removes an alias", async () => {
    render(<MailboxAliases addressId="addr-ops" mailbox="ops@example.test" onChanged={vi.fn()} />);
    fireEvent.click(screen.getByLabelText("Remove alias buying@example.test"));
    await waitFor(() => expect(del).toHaveBeenCalledWith("/api/mail-center/addresses/addr-ops/aliases/al-1"));
  });

  it("shows the server's refusal and keeps what was typed", async () => {
    post.mockRejectedValue(new Error("409: That address is already a mailbox."));
    const onChanged = vi.fn();
    render(<MailboxAliases addressId="addr-ops" mailbox="ops@example.test" onChanged={onChanged} />);
    const input = screen.getByLabelText("Alias address") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "sales@example.test" } });
    fireEvent.click(screen.getByText("Add alias"));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("That address is already a mailbox."));
    expect(input.value).toBe("sales@example.test");
    expect(onChanged).not.toHaveBeenCalled();
  });
});
