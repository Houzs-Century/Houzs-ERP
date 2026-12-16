import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), put: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));

import { AiConnectorAlerts, AiConnectorWeeklyReport, type AlertsView } from "./AiConnectorAlerts";

const view = (over: Partial<AlertsView> = {}): AlertsView => ({
  isAdmin: false,
  allowed: true,
  types: [
    { key: "so_overdue", name: "Sales orders past the delivery date", to: "the salesperson", module: "Sales orders", on: true, mine: true },
    { key: "po_late", name: "Purchase orders late from the supplier", to: "the person who raised the PO", module: "Purchase orders", on: false, mine: true },
  ],
  rules: [{ label: "Limit", value: "10 alerts per person per day" }],
  runs: [],
  ...over,
});

beforeEach(() => api.put.mockResolvedValue({}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AI Connector: alerts", () => {
  it("staff see only their own switches for the types the company has on", async () => {
    api.get.mockResolvedValue(view());
    render(<AiConnectorAlerts />);
    const mine = await screen.findByRole("switch", { name: "Sales orders past the delivery date for me" });
    expect(screen.queryByRole("switch", { name: /for the company/ })).toBeNull();
    expect(screen.queryByText("Purchase orders late from the supplier")).toBeNull();
    fireEvent.click(mine);
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/api/mcp-admin/me/alerts", { type: "so_overdue", on: false }));
    await waitFor(() => expect(mine.getAttribute("aria-checked")).toBe("false"));
  });

  it("the admin switches a type on for the company and sees the last run", async () => {
    api.get.mockResolvedValue(view({ isAdmin: true, runs: [{ day: "2026-12-17", people: 3, sent: 7, deferred: 0, hidden: 1 }] }));
    render(<AiConnectorAlerts />);
    const po = await screen.findByRole("switch", { name: "Purchase orders late from the supplier for the company" });
    expect(screen.getByText("2026-12-17: 7 alerts to 3 people")).toBeTruthy();
    fireEvent.click(po);
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/api/mcp-admin/admin/alerts", { type: "po_late", on: true }));
  });

  it("shows the error when a switch cannot be saved", async () => {
    api.get.mockResolvedValue(view());
    api.put.mockRejectedValueOnce(new Error("Only the AI Connector admin can do that."));
    render(<AiConnectorAlerts />);
    fireEvent.click(await screen.findByRole("switch", { name: "Sales orders past the delivery date for me" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});

describe("AI Connector: weekly report", () => {
  it("shows the newest week's text, and says when there is none yet", async () => {
    api.get.mockResolvedValue({ full: false, reports: [{ weekStart: "2026-12-07", createdAt: "x", full: false, text: "Questions asked: 40 (3 people)" }] });
    render(<AiConnectorWeeklyReport />);
    expect(await screen.findByText(/Questions asked: 40/)).toBeTruthy();
    cleanup();
    api.get.mockResolvedValue({ full: false, reports: [] });
    render(<AiConnectorWeeklyReport />);
    expect(await screen.findByText(/No report yet/)).toBeTruthy();
  });
});
