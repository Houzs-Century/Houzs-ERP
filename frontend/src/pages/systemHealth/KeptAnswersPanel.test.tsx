import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../hooks/useToast";
import { RefusedClockIns } from "../hr/RefusedClockIns";
import { KeptAnswersPanel } from "./KeptAnswersPanel";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../../api/client", () => ({ api: { get, post }, onForbidden: () => () => {} }));

const show = (page: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider>{page}</ToastProvider></QueryClientProvider>);

beforeEach(() => {
  get.mockReset();
  post.mockReset().mockResolvedValue({ ok: true });
});

describe("customer answers kept during maintenance", () => {
  it("takes no room when nothing waits", async () => {
    get.mockResolvedValue({ waiting: 0, failed: [] });
    show(<KeptAnswersPanel />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByText(/Customer answers/)).toBeNull();
  });

  it("says in words what the customer answered and why it did not go in, and tries it again", async () => {
    get.mockResolvedValue({ waiting: 2, failed: [{ id: "a b", at: "2030-01-15T02:00:00.000Z", why: "Order not found: SO-TEST-9.", body: { event: "confirm", ref: "SO-TEST-9" } }] });
    show(<KeptAnswersPanel />);
    expect(await screen.findByText("Customer confirmed: SO-TEST-9")).toBeTruthy();
    expect(screen.getByText(/2 waiting/)).toBeTruthy();
    expect(screen.getByText(/Order not found: SO-TEST-9/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/system-upgrade/held/a%20b/again", {}));
  });

  it("says so when the list cannot be read", async () => {
    get.mockRejectedValue(new Error("No answer"));
    show(<KeptAnswersPanel />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not check the customer answers");
  });
});

describe("clock-ins pressed during maintenance", () => {
  it("lists who pressed, and clears exactly the lines on show", async () => {
    get.mockResolvedValue({ rows: [{ id: "one", at: "2030-01-15T02:00:00.000Z", employee: { id: 1, empNo: "T-001", name: "Test Person" } }, { id: "two", at: "2030-01-15T02:05:00.000Z", employee: null }] });
    show(<RefusedClockIns />);
    expect(await screen.findByText("T-001 Test Person")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /clear the list/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/system-upgrade/clock-ins/done", { ids: ["one", "two"] }));
  });
});
