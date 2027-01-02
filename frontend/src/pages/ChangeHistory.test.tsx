import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeHistory } from "./ChangeHistory";
import { HUB_HEALTH_URL, SystemHealthMoved } from "./SystemHealthMoved";

const { apiGet, answer } = vi.hoisted(() => ({ apiGet: vi.fn(), answer: { value: {} as Record<string, unknown> } }));
vi.mock("../api/client", () => ({ api: { get: apiGet } }));
vi.mock("../components/Layout", () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock("../components/DataTable", () => ({
  DataTable: ({ rows }: { rows: Array<{ id: number; summary: string }> }) => <ul>{rows.map((r) => <li key={r.id}>{r.summary}</li>)}</ul>,
}));

const row = { id: 1, created_at: "2027-01-01T02:00:00Z", actor_id: 3, actor_email: "a@example.test", action: "role.update", entity_type: "role", entity_id: "1", summary: "Changed a test role" };
const open = (at = "/change-history") => render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={[at]}><ChangeHistory /></MemoryRouter>
  </QueryClientProvider>,
);

beforeEach(() => {
  apiGet.mockReset().mockImplementation(async () => answer.value);
  answer.value = { success: true, own_only: true, data: [row], summary: { byAction: [], byResource: [] } };
});

describe("Change History", () => {
  it("lists the changes and says when only the reader's own are shown", async () => {
    open();
    expect(await screen.findByText("Changed a test role")).toBeTruthy();
    expect(screen.getByText(/Only the changes you made yourself/)).toBeTruthy();
    expect(apiGet).toHaveBeenCalledWith("/api/admin/health/audit-feed?range=24h");
  });

  it("asks for another period and for the sensitive ones", async () => {
    open("/change-history?range=7d");
    await screen.findByText("Changed a test role");
    fireEvent.click(screen.getByRole("button", { name: /Accounts, rights and money only/ }));
    await vi.waitFor(() => expect(apiGet).toHaveBeenLastCalledWith("/api/admin/health/audit-feed?range=7d&sensitive=1"));
  });

  it("a list that could not be read is not shown as empty", async () => {
    answer.value = { success: false, error: "x", data: [], summary: { byAction: [], byResource: [] } };
    open();
    expect(await screen.findByText(/could not be read/)).toBeTruthy();
    expect(screen.queryByText(/No change/)).toBeNull();
  });
});

describe("the old System Health address", () => {
  it("points to IT Support and to Change History", () => {
    render(<MemoryRouter><SystemHealthMoved /></MemoryRouter>);
    expect(screen.getByRole("link", { name: /Open IT Support/ }).getAttribute("href")).toBe(HUB_HEALTH_URL);
    expect(screen.getByRole("link", { name: "Change History" }).getAttribute("href")).toBe("/change-history");
  });
});
