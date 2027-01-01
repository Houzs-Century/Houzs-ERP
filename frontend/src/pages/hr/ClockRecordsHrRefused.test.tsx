import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../hooks/useToast";
import { ClockRecordsHrRefused } from "./ClockRecordsHrRefused";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../../api/client", () => ({ api: { get, post }, onForbidden: () => () => {} }));

const onOpenDay = vi.fn();
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider><ClockRecordsHrRefused onOpenDay={onOpenDay} /></ToastProvider></QueryClientProvider>,
);
const row = { id: "r1", empNo: "T001", name: "Test Person", clockIn: "2026-12-19T01:00:00.000Z", workDate: "2026-12-19", why: "The shift is longer than 16 hours.", next: "Correct the clock-out." };

beforeEach(() => { get.mockReset(); post.mockReset().mockResolvedValue({ ok: true }); onOpenDay.mockReset(); });

describe("clock records Houzs HR did not take", () => {
  it("says who, why and what to do, opens the day, and comes off the list", async () => {
    get.mockResolvedValueOnce({ rows: [row] }).mockResolvedValue({ rows: [] });
    show();
    expect(await screen.findByText("1 clock record Houzs HR did not take")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByText(/T001 Test Person/)).toBeTruthy();
    expect(screen.getByText("The shift is longer than 16 hours.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open that day" }));
    expect(onOpenDay).toHaveBeenCalledWith("2026-12-19");
    fireEvent.click(screen.getByRole("button", { name: "Dealt with" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/hr/attendance/hr-refused/r1/done", {}));
    await waitFor(() => expect(screen.queryByText(/Houzs HR did not take/)).toBeNull());
  });

  it("takes no room when nothing was refused, and says so when it could not check", async () => {
    get.mockResolvedValueOnce({ rows: [] });
    const { container, unmount } = show();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.querySelector("section")).toBeNull();
    unmount();
    get.mockRejectedValueOnce(new Error("offline"));
    show();
    expect((await screen.findByRole("alert")).textContent).toContain("Could not check");
  });
});
