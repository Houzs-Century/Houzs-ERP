import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));
const { auth } = vi.hoisted(() => ({ auth: { perms: [] as string[] } }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ can: (p: string) => auth.perms.includes("*") || auth.perms.includes(p) }) }));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { AiConnectorApprovalsPanel, dayRange, lastDayText } from "./AiConnectorApprovalsPanel";

const wrap = (n: ReactNode) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{n}</QueryClientProvider>;
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Away? Let someone approve for you", () => {
  it("nothing for someone without AI Connector access, and nothing is read", () => {
    render(wrap(<AiConnectorApprovalsPanel viewer={{ allowed: false, isAdmin: false }} />));
    expect(api.get).not.toHaveBeenCalled();
  });

  it("pick a colleague, a last day and a note, then Start", async () => {
    api.get.mockImplementation(async (path: string) => (path.startsWith("/api/mcp-admin/me/delegation/colleagues") ? { colleagues: [{ id: 7, name: "ZZTEST Mei" }] } : { active: null, forOthers: [], decisions: [] }));
    api.post.mockResolvedValue({ ok: true });
    render(wrap(<AiConnectorApprovalsPanel viewer={{ allowed: true, isAdmin: false }} />));
    fireEvent.click(await screen.findByRole("button", { name: "Pick a colleague" }));
    fireEvent.click(await screen.findByRole("button", { name: "ZZTEST Mei" }));
    fireEvent.change(screen.getByLabelText(/Note/), { target: { value: "ZZTEST leave" } });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/delegation", { delegateId: 7, until: dayRange(Date.now()).min, note: "ZZTEST leave" }));
  });

  it("the active chip says who and until when, and Stop stops it", async () => {
    api.get.mockResolvedValue({ active: { id: "mcpd_aaaaaaaaaaaaaaaaaaaaaaaa", delegateId: 7, delegateName: "ZZTEST Mei", endsAt: "2026-12-20T16:00:00.000Z", note: "", startsAt: "" }, forOthers: [], decisions: [{ actionId: "mcpx_1", delegateName: "ZZTEST Mei", decision: "approve", ok: true, title: "Edit ZZTEST-SO-1", note: "", at: "2026-12-17T03:00:00Z" }] });
    api.post.mockResolvedValue({ ok: true });
    render(wrap(<AiConnectorApprovalsPanel viewer={{ allowed: true, isAdmin: false }} />));
    expect(await screen.findByText("ZZTEST Mei approves for you until 2026/12/20")).toBeTruthy();
    expect(screen.getByText(/ZZTEST Mei approved: Edit ZZTEST-SO-1/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/delegation/mcpd_aaaaaaaaaaaaaaaaaaaaaaaa/stop"));
  });

  it("the last pickable day is 30 days ahead; endsAt shows as its own last day", () => {
    expect(dayRange(Date.parse("2026-12-17T02:00:00Z"))).toEqual({ min: "2026-12-17", max: "2027-01-16" });
    expect(lastDayText("2026-12-17T16:00:00.000Z")).toBe("2026/12/17");
  });
});
