import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));
vi.mock("./aiApprovalPdf", () => ({ approvalPdf: vi.fn(async () => "pdf") }));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { AiApprovals, leftText, type ApprovalItem } from "./AiConnectorApprovals";
import { MobileAiApprovals } from "../mobile/MobileAiApprovals";
import { destinationScreen } from "../mobile/MobileApp";

const item = (over: Partial<ApprovalItem>): ApprovalItem => ({
  id: "mcpx_1",
  state: "waiting",
  title: "Edit ZZTEST-SO-1",
  module: "sales",
  tier: "high",
  company: "HOUZS",
  pairs: [{ field: "remark", before: "ZZTEST old", after: "ZZTEST new" }],
  lines: ["Company: HOUZS"],
  createdAt: "2026-12-17T01:00:00Z",
  expiresAt: new Date(Date.now() + 90 * 60_000).toISOString(),
  decidedAt: "",
  result: "",
  ...over,
});

const LISTS: Record<string, ApprovalItem[]> = {
  waiting: [item({})],
  done: [item({ id: "mcpx_2", state: "failed", decidedAt: "2026-12-17T02:00:00Z", result: "HTTP 409" })],
  rejected: [],
  expired: [],
};
let DELEGATED: ApprovalItem[] = [];
const wrap = (n: ReactNode) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{n}</QueryClientProvider>;

beforeEach(() => {
  api.get.mockImplementation(async (path: string) => {
    if (path === "/api/mcp-admin/me/approvals/delegated") return { items: DELEGATED };
    const state = path.split("state=")[1];
    return { items: LISTS[state], counts: { waiting: 1, done: 1, rejected: 0, expired: 0 } };
  });
  api.post.mockResolvedValue({ ok: true, done: false, message: "Rejected. Nothing was changed." });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  DELEGATED = [];
});

describe("Approvals page (desktop)", () => {
  it("Waiting: before -> after per field, risk, module, company, time left, Approve / Reject", async () => {
    render(wrap(<AiApprovals focus={false} />));
    expect(await screen.findByText("ZZTEST old")).toBeTruthy();
    expect(screen.getByText("ZZTEST new")).toBeTruthy();
    expect(screen.getByText("High-risk")).toBeTruthy();
    expect(screen.getByText("sales")).toBeTruthy();
    expect(screen.getByText(/Expires \d\d:\d\d \(Malaysia time\), in 1 h 30 min/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Waiting (1)" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/mcpx_1/reject"));
    expect(await screen.findByText("Rejected. Nothing was changed.")).toBeTruthy();
  });

  it("Done lists an approved change the ERP refused, with its result and no buttons", async () => {
    render(wrap(<AiApprovals focus />));
    fireEvent.click(await screen.findByRole("tab", { name: "Done (1)" }));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/list?state=done", expect.anything()));
    expect(await screen.findByText("Approved, the ERP refused it")).toBeTruthy();
    expect(screen.getByText(/HTTP 409/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("time left in minutes, then hours", () => {
    const now = Date.parse("2026-12-17T00:00:00Z");
    expect(leftText("2026-12-17T00:09:30Z", now)).toBe("10 min");
    expect(leftText("2026-12-17T03:00:00Z", now)).toBe("3 h");
    expect(leftText("2026-12-17T23:59:00Z", now)).toBe("23 h 59 min");
    expect(leftText("2026-12-18T00:00:00Z", now)).toBe("24 h");
    expect(leftText("2026-12-16T23:00:00Z", now)).toBe("0 min");
  });
});

describe("Approvals page (phone)", () => {
  it("the /ai-connector row opens the phone page, which lists and decides the same items", async () => {
    expect(destinationScreen("/ai-connector", "AI Approvals")).toEqual({ t: "ai-approvals" });
    api.post.mockResolvedValue({ ok: true, done: true, message: "Done: the ERP saved the change under your name." });
    render(wrap(<MobileAiApprovals onBack={() => undefined} />));
    expect(await screen.findByText("Before: ZZTEST old")).toBeTruthy();
    expect(screen.getByText("After: ZZTEST new")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/mcpx_1/approve"));
    expect(await screen.findByText(/Done: the ERP saved/)).toBeTruthy();
  });
});

describe("bulk Approve / Reject", () => {
  beforeEach(() => {
    LISTS.waiting = [item({}), item({ id: "mcpx_3", title: "Edit ZZTEST-SO-3" })];
  });
  afterEach(() => {
    LISTS.waiting = [item({})];
  });

  it("desktop: Approve all asks first, then posts every waiting id once and reports how many went through", async () => {
    api.post.mockResolvedValue({ results: [{ id: "mcpx_1", ok: true, done: true, message: "Done." }, { id: "mcpx_3", ok: false, done: false, message: "Not done: the record changed." }], done: 1, total: 2 });
    render(wrap(<AiApprovals focus />));
    fireEvent.click(await screen.findByRole("button", { name: "Approve all (2)" }));
    expect(api.post).not.toHaveBeenCalled();
    expect(screen.getByText(/Approve 2 changes at once\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes, approve 2" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/bulk", { ids: ["mcpx_1", "mcpx_3"], decision: "approve" }));
    expect(await screen.findByText(/Approved and done: 1 of 2\. Not done: 1, for example: Not done: the record changed\./)).toBeTruthy();
  });

  it("phone: Reject all, Cancel posts nothing", async () => {
    api.post.mockResolvedValue({ results: [{ id: "mcpx_1", ok: true, done: false, message: "Rejected." }, { id: "mcpx_3", ok: true, done: false, message: "Rejected." }], done: 2, total: 2 });
    render(wrap(<MobileAiApprovals onBack={() => undefined} />));
    fireEvent.click(await screen.findByRole("button", { name: "Reject all (2)" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reject all (2)" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, reject 2" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/bulk", { ids: ["mcpx_1", "mcpx_3"], decision: "reject" }));
    expect(await screen.findByText("Rejected: 2 of 2.")).toBeTruthy();
  });

  it("one waiting item: no bulk buttons", async () => {
    LISTS.waiting = [item({})];
    render(wrap(<AiApprovals focus />));
    await screen.findByText("ZZTEST old");
    expect(screen.queryByRole("button", { name: /Approve all/ })).toBeNull();
  });
});

describe("approving for someone who is away", () => {
  it("their waiting change is tagged with their name; a blocked one shows no values and only Reject", async () => {
    DELEGATED = [
      item({ id: "mcpx_d1", title: "Edit ZZTEST-SO-9", forOwner: { id: 41, name: "ZZTEST Boss" }, pairs: [{ field: "unit_cost", before: "hidden (no access)", after: "hidden (no access)" }] }),
      item({ id: "mcpx_d2", title: "Approve ZZTEST case", forOwner: { id: 41, name: "ZZTEST Boss" }, pairs: [], blocked: "requirePermission(service_cases.approve)", valuesHidden: true }),
    ];
    api.post.mockResolvedValue({ ok: true, done: true, message: "Done for ZZTEST Boss." });
    render(wrap(<AiApprovals focus={false} />));
    expect(await screen.findByText("Waiting for people you approve for")).toBeTruthy();
    expect(screen.getAllByText("For ZZTEST Boss")).toHaveLength(2);
    expect(screen.getAllByText("hidden (no access)")).toHaveLength(2);
    expect(screen.getByText(/the ERP requires requirePermission\(service_cases\.approve\)/)).toBeTruthy();
    const approves = screen.getAllByRole("button", { name: "Approve" });
    expect(approves).toHaveLength(2);
    fireEvent.click(approves[1]);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/delegated/mcpx_d1/approve"));
  });
});
