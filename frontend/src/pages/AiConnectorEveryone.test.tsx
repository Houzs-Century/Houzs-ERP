import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));
const { auth } = vi.hoisted(() => ({ auth: { perms: [] as string[] } }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ can: (p: string) => auth.perms.includes("*") || auth.perms.includes(p) }) }));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { AiConnectorEveryone, decidedText, type EveryoneItem } from "./AiConnectorEveryone";
import { AiConnectorApprovalsPanel } from "./AiConnectorApprovalsPanel";

const wrap = (n: ReactNode) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{n}</QueryClientProvider>;
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const row = (over: Partial<EveryoneItem>): EveryoneItem => ({
  id: "mcpx_1",
  state: "waiting",
  title: "Edit ZZTEST-SO-1",
  module: "sales-orders",
  tier: "high",
  company: "HOUZS",
  pairs: [{ field: "remark", before: "ZZTEST old", after: "ZZTEST new" }],
  lines: [],
  createdAt: "2026-12-17T01:00:00Z",
  expiresAt: new Date(Date.now() + 5 * 3600_000).toISOString(),
  decidedAt: "",
  result: "",
  ownerId: 41,
  ownerName: "ZZTEST Mei",
  decidedBy: "",
  decidedAs: "",
  ...over,
});

describe("Everyone view (Super Admin)", () => {
  it("says it can stop but never approve; someone else's waiting change has Stop with a confirm, no Approve, no bulk", async () => {
    api.get.mockResolvedValue({ me: 1, items: [row({}), row({ id: "mcpx_mine", ownerId: 1, ownerName: "ZZTEST Boss" }), row({ id: "mcpx_d", state: "done", decidedAs: "stand-in", decidedBy: "ZZTEST Ali" })] });
    api.post.mockResolvedValue({ ok: true });
    render(wrap(<AiConnectorEveryone />));
    expect(await screen.findByText(/You can never approve it for them/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
    expect(screen.getByText("Your own change: decide it in your list above.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Stop" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, stop it" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/everyone/mcpx_1/stop"));
    expect(await screen.findByText("Stopped. ZZTEST Mei was told; nothing was changed.")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    expect(screen.getByText(/Approved by ZZTEST Ali \(stand-in\)/)).toBeTruthy();
  });

  it("anyone the server refuses (403) sees nothing", async () => {
    api.get.mockRejectedValue(Object.assign(new Error("Only a Super Admin can see or stop other people's AI changes."), { status: 403 }));
    const { container } = render(wrap(<AiConnectorEveryone />));
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("only a Super Admin's panel asks for it (a plain connector admin never polls into a 403)", async () => {
    api.get.mockResolvedValue({ active: null, forOthers: [], decisions: [] });
    for (const [perms, isAdmin] of [[[], false], [["ai_connector.manage"], true]] as const) {
      auth.perms = [...perms];
      render(wrap(<AiConnectorApprovalsPanel viewer={{ allowed: true, isAdmin }} />));
      await screen.findByText("Away? Let someone approve for you");
      expect(api.get.mock.calls.map((c) => c[0])).not.toContain("/api/mcp-admin/me/approvals/everyone");
      cleanup();
    }
    auth.perms = ["*"];
    render(wrap(<AiConnectorApprovalsPanel viewer={{ allowed: true, isAdmin: true }} />));
    await waitFor(() => expect(api.get.mock.calls.map((c) => c[0])).toContain("/api/mcp-admin/me/approvals/everyone"));
    auth.perms = [];
  });

  it("who decided", () => {
    expect(decidedText(row({ state: "rejected", decidedAs: "super-admin", decidedBy: "ZZTEST Boss" }))).toBe("Stopped by ZZTEST Boss (Super Admin).");
    expect(decidedText(row({ state: "rejected", decidedAs: "person", decidedBy: "ZZTEST Mei" }))).toBe("Rejected by ZZTEST Mei.");
    expect(decidedText(row({ state: "expired" }))).toBe("Expired without a decision.");
    expect(decidedText(row({}))).toBe("");
  });
});
