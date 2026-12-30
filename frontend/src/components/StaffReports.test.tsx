import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StaffReports } from "./StaffReports";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../api/client", () => ({ api: { get, post } }));

const report = {
  id: 5, surface: "project_chat", target_kind: "message", project_id: 12, reason_label: "Sexual", note: "see this",
  excerpt: "the message", created_at: "2026-12-29T01:00:00Z", handled_at: null, reported_name: "A Person", reporter_name: "B Person",
};

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffReports />
    </QueryClientProvider>,
  );

beforeEach(() => {
  get.mockReset().mockResolvedValue({ data: [report] });
  post.mockReset().mockResolvedValue({ ok: true });
});

describe("Staff reports", () => {
  it("shows who and what was reported, and removes the message", async () => {
    mount();
    await waitFor(() => expect(screen.getByText("the message")).toBeTruthy());
    expect(screen.getByText(/About A Person · Sent by B Person/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove message" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/content-reports/5/done", { remove: true }));
  });

  it("says when there is nothing", async () => {
    get.mockResolvedValue({ data: [] });
    mount();
    await waitFor(() => expect(screen.getByText("No reports.")).toBeTruthy());
  });
});
