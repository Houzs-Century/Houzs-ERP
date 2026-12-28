import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { get: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));

import { AiConnectorQualityPanel, wrongStatus } from "./AiConnectorQualityPanel";

const ROW = { id: "fb_1", at: "2026-12-16T03:00:00.000Z", staffId: "9", name: "ZZTEST Staff", kind: "number", metricId: "erp.sales.amount_rm", question: "sales this month", mcpValue: "5000", staffValue: "5200", status: "filed", ticket: "IT-0001" };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AI Connector: Activity > Wrong answers", () => {
  it("lists reports with both numbers and the IT ticket; the admin sees who filed", async () => {
    api.get.mockResolvedValue({ everyone: true, rows: [ROW] });
    render(<AiConnectorQualityPanel viewer={{ allowed: true, isAdmin: true }} />, { wrapper: MemoryRouter });
    expect(await screen.findByText("sales this month")).toBeTruthy();
    expect(screen.getByText("IT ticket IT-0001").getAttribute("href")).toBe("/it-support?request=IT-0001");
    expect(screen.getByText(/ZZTEST Staff/)).toBeTruthy();
    expect(screen.getByText(/Everyone's reports/)).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("/api/mcp-admin/wrong-answers", expect.anything());
  });

  it("says so when there are none, and reads nothing for someone without the connector", async () => {
    api.get.mockResolvedValue({ everyone: false, rows: [] });
    render(<AiConnectorQualityPanel viewer={{ allowed: true, isAdmin: false }} />, { wrapper: MemoryRouter });
    expect(await screen.findByText("No wrong answers reported.")).toBeTruthy();
    cleanup();
    api.get.mockClear();
    const { container } = render(<AiConnectorQualityPanel viewer={{ allowed: false, isAdmin: false }} />, { wrapper: MemoryRouter });
    expect(container.innerHTML).toBe("");
    expect(api.get).not.toHaveBeenCalled();
  });

  it("staff see their own reports and never who filed, even if the server said everyone", async () => {
    api.get.mockResolvedValue({ everyone: true, rows: [ROW] });
    render(<AiConnectorQualityPanel viewer={{ allowed: true, isAdmin: false }} />, { wrapper: MemoryRouter });
    expect(await screen.findByText("sales this month")).toBeTruthy();
    expect(screen.queryByText(/ZZTEST Staff/)).toBeNull();
    expect(screen.getByText(/Your own reports/)).toBeTruthy();
  });

  it("names a report that never became a ticket", () => {
    expect(wrongStatus({ status: "hub_not_configured", ticket: "" })).toMatch(/not connected/);
    expect(wrongStatus({ status: "hub_failed", ticket: "" })).toMatch(/did not answer/);
  });
});
