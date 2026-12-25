import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  answers: {} as Record<string, { data?: unknown; error?: string }>,
  asked: [] as string[],
  may: [] as string[],
  cohort: null as string | null,
  reload: vi.fn(),
}));
vi.mock("../hooks/useQuery", () => ({
  useQuery: (key: string, _load: unknown, _deps: unknown, o?: { enabled?: boolean }) => {
    if (o?.enabled !== false) h.asked.push(key);
    const a = h.answers[key] ?? {};
    return { data: a.data ?? null, error: a.error ?? null, loading: !a.data && !a.error, fetching: false, placeholder: false, reload: h.reload };
  },
  buildQueryKey: (key: string) => ["uq", key],
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, name: "Mei", project_finance_viewer: false, position_policy: { cohort: h.cohort } }, can: (p: string) => h.may.includes(p), pageAccess: () => "none" }),
}));
vi.mock("../components/AnnouncementDashboard", () => ({ AckTrendCard: () => null, AnnouncementBannerStack: () => null, TeamPendingCard: () => null }));
import { Overview } from "./Overview";

const LIST = { my_tasks: [], review_queue: [], blockers: [], this_week: [], incomplete: false };
const LATE = { type: "assr_breach", id: 41, title: "ASSR/2611-004", subtitle: "Tan · 6 days past the due date", severity: "error", link: "/assr/41" };
const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
const show = () => render(
  <QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={["/"]}><Overview /><Where /></MemoryRouter></QueryClientProvider>,
);
beforeEach(() => { h.answers = {}; h.asked = []; h.may = []; h.cohort = null; h.reload.mockReset(); });

describe("the home page", () => {
  it("opens the very case that was pressed", () => {
    h.answers = { "/api/inbox": { data: { ...LIST, blockers: [LATE] } } };
    show();
    expect(screen.getByText("1 thing needs you")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /ASSR\/2611-004/ }));
    expect(screen.getByTestId("where").textContent).toBe("/assr/41");
  });

  it("a list that did not load is never called empty", () => {
    h.answers = { "/api/inbox": { error: "500" } };
    show();
    expect(screen.queryByText(/Nothing needs you/)).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("could not be loaded");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(h.reload).toHaveBeenCalled();
  });

  it("a list that came only in part says so", () => {
    h.answers = { "/api/inbox": { data: { ...LIST, incomplete: true } } };
    show();
    expect(screen.queryByText(/Nothing needs you/)).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Part of this list could not be loaded");
  });

  it("says nothing needs the person only when the whole list came back empty", () => {
    h.answers = { "/api/inbox": { data: LIST } };
    show();
    expect(screen.getAllByText(/Nothing needs you right now/).length).toBeGreaterThan(0);
  });

  it("asks only for the figures the person may see", () => {
    h.answers = { "/api/inbox": { data: LIST } };
    show();
    expect(h.asked).toEqual(["/api/inbox"]);
    expect(screen.queryByText("Where the business needs attention")).toBeNull();
  });

  it("shows what is wrong in the business to those who run it, not to a salesperson or a driver", () => {
    h.answers = { "/api/inbox": { data: LIST }, "/api/assr/summary": { data: { active_count: 3, breach_count: 1 } } };
    h.may = ["service_cases.read"];
    for (const [cohort, sees] of [["full", true], ["god", true], ["sales", false], ["restricted", false]] as const) {
      h.cohort = cohort;
      const { unmount } = show();
      expect(screen.queryByText("Where the business needs attention") !== null).toBe(sees);
      expect(screen.getByText("Open service cases")).toBeTruthy();
      unmount();
    }
  });

  it("a figure that did not load says so instead of showing zero", () => {
    h.may = ["service_cases.read"];
    h.answers = { "/api/inbox": { data: LIST }, "/api/assr/summary": { error: "500" } };
    show();
    const figure = screen.getByRole("button", { name: /Open service cases/ });
    expect(figure.textContent).toContain("Could not load");
    expect(figure.textContent).not.toContain("0");
  });
});
