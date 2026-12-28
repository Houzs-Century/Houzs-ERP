import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));

import { BRIEF_TIMES, BriefEmails, type BriefContent, type BriefView } from "./AiConnectorBrief";

const BRIEF: BriefContent = {
  today: "2026-11-27",
  items: 1,
  waiting: [],
  sections: [{ title: "Your sales orders due", count: 1, extra: "1 overdue", note: "", lines: [{ label: "SO-1", path: "/scm/sales-orders/SO-1", text: "Lim", overdue: true }], listPath: null }],
  gaps: [],
  notes: ["You don't have access to service cases."],
};
const mount = (url = "/ai-connector") => render(<MemoryRouter initialEntries={[url]}><BriefEmails /></MemoryRouter>);

const THRESHOLDS = { soOverdueMinRm: 5000, poOverdueMinRm: 5000, newlyOverdueDays: 2, slaNewlyPastHours: 24, stockNegative: true, repeatAfterDays: 7, maxLinesPerCheck: 15, batchPerRun: 10, runBudgetMs: 120000 };
const view = (over: Partial<BriefView> = {}): BriefView => ({
  allowed: true,
  prefs: { briefEnabled: false, time: "08:00", days: "weekdays", alertsEnabled: false },
  lastBriefDay: null,
  schedule: { brief: "Checked every 15 minutes.", alerts: "Checked every 30 minutes." },
  ...over,
});

beforeEach(() => {
  api.get.mockImplementation(async (p: string) => (p.endsWith("/now") ? BRIEF : view()));
  api.put.mockImplementation(async (_p: string, body: BriefView["prefs"]) => view({ prefs: body }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AI Connector: brief and alerts in the app", () => {
  it("offers every quarter hour of the day", () => {
    expect(BRIEF_TIMES).toHaveLength(96);
    expect(BRIEF_TIMES[32]).toBe("08:00");
    expect(BRIEF_TIMES.at(-1)).toBe("23:45");
  });

  it("opts in with a time and days, and saves only what changed", async () => {
    mount();
    const brief = (await screen.findByRole("checkbox", { name: "Morning brief" })) as HTMLInputElement;
    expect(brief.checked).toBe(false);
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(brief);
    fireEvent.change(screen.getByLabelText("Time (Malaysia)"), { target: { value: "07:30" } });
    fireEvent.change(screen.getByLabelText("Days"), { target: { value: "daily" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/api/mcp-admin/me/brief", { briefEnabled: true, time: "07:30", days: "daily", alertsEnabled: false }));
    expect(await screen.findByText("Saved.")).toBeTruthy();
  });

  it("shows the brief on the button, and by itself when opened from the notice", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Show my brief now" }));
    expect((await screen.findByRole("link", { name: "SO-1" })).getAttribute("href")).toBe("/scm/sales-orders/SO-1");
    expect(screen.getByText("You don't have access to service cases.")).toBeTruthy();
    cleanup();
    mount("/ai-connector?brief=1");
    expect(await screen.findByRole("link", { name: "SO-1" })).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("shows a refusal in plain words", async () => {
    mount();
    const button = await screen.findByRole("button", { name: "Show my brief now" });
    api.get.mockRejectedValueOnce(new Error("The brief could not be shown: no access"));
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toContain("could not be shown");
  });

  it("shows admins the thresholds read-only, and staff without access no switches", async () => {
    api.get.mockResolvedValueOnce(view({ thresholds: THRESHOLDS }));
    mount();
    expect(await screen.findByText("Alert thresholds (admin view, read-only)")).toBeTruthy();
    expect(screen.getAllByText("RM 5,000")).toHaveLength(2);
    cleanup();
    api.get.mockResolvedValueOnce(view({ allowed: false }));
    mount();
    expect(await screen.findByText("Available once AI Connector is turned on for you.")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
