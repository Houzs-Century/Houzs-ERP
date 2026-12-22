import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), post: vi.fn(), del: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));
const pdf = vi.hoisted(() => ({ approvalPdf: vi.fn(async () => "JVBERi0-made-by-the-erp") }));
vi.mock("./aiApprovalPdf", () => pdf);

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { AiConnector } from "./AiConnector";
import type { ApprovalItem } from "./AiConnectorApprovals";

let waiting: ApprovalItem[] = [];
const item = (over: Partial<ApprovalItem>): ApprovalItem => ({
  id: "mcpx_1",
  state: "waiting",
  title: "",
  module: "assr",
  tier: "high",
  company: "HOUZS",
  pairs: [],
  lines: [],
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
  decidedAt: "",
  result: "",
  ...over,
});
const page = (url = "/ai-connector") => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[url]}>
      <AiConnector />
    </MemoryRouter>
  </QueryClientProvider>
);

const ME = { allowed: true, isAdmin: true, pendingRequest: null, connectorUrl: "https://erp.test/api/mcp", apps: [] };
const overview = (actionsEnabled: boolean) => ({
  connectorUrl: "https://erp.test/api/mcp",
  actionsEnabled,
  actionSwitches: { mailReply: replyOn, note: false },
  stats: { connectedPeople: 0, callsToday: 2, refusedToday: 0, waiting: 0 },
  requests: [],
  connected: [],
  allowed: [],
  calls: [{ id: "k1", userId: 3, name: "Adrian", app: "Claude", tool: "propose_email", target: 'propose email to a@b.test: "Quote"', status: 200, ok: true, note: "", ms: 40, at: "2026-11-26T02:00:00Z" }],
  staff: [],
});

let on = false;
let replyOn = false;
let superAdmin = true;
let planStatus = 404;
beforeEach(() => {
  superAdmin = true;
  planStatus = 404;
  on = false;
  replyOn = false;
  waiting = [];
  api.get.mockImplementation(async (path: string) => {
    if (path === "/api/mcp-admin/me") return ME;
    if (path.startsWith("/api/mcp-admin/me/approvals/list?state=")) return { items: path.endsWith("=waiting") ? waiting : [], counts: { waiting: waiting.length, done: 0, rejected: 0, expired: 0 } };
    if (path === "/api/mcp-admin/admin/overview") return overview(on);
    if (path === "/api/mcp-admin/alerts") return { isAdmin: superAdmin, allowed: true, types: [], rules: [], runs: [] };
    if (path === "/api/mcp-admin/admin/switch-plan") throw Object.assign(new Error("Not found"), { status: planStatus });
    if (path === "/api/mcp-admin/me/brief") return { allowed: true, email: "me@erp.test", prefs: { briefEnabled: false, time: "08:00", days: "weekdays", alertsEnabled: false }, lastBriefDay: null, schedule: { brief: "b", alerts: "a" } };
    throw new Error(`unexpected ${path}`);
  });
  api.post.mockImplementation(async (path: string, body: { enabled?: boolean; kind?: string }) => {
    if (path === "/api/mcp-admin/admin/actions" && body.kind === "mail_reply") replyOn = body.enabled === true;
    else if (path === "/api/mcp-admin/admin/actions") on = body.enabled === true;
    else if (path.startsWith("/api/mcp-admin/me/approvals/")) {
      waiting = [];
      return { ok: true, done: true, message: "Done: the ERP saved the change under your name." };
    }
    return { ok: true };
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AI Connector admin: AI actions switch", () => {
  it("starts OFF, turns on with the admin's click (older switches while the server has no switch plan)", async () => {
    render(page("/ai-connector?tab=permissions"));
    const box = (await screen.findByRole("checkbox", { name: "Allow AI actions (meetings, email)" })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText("Off: connected AIs can only read.")).toBeTruthy();

    fireEvent.click(box);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/admin/actions", { enabled: true }));
    await waitFor(() => expect((screen.getByRole("checkbox", { name: "Allow AI actions (meetings, email)" }) as HTMLInputElement).checked).toBe(true));
    expect(screen.getByText(/On: connected AIs may propose/)).toBeTruthy();
  });

  it("each new action has its own switch, OFF by default", async () => {
    render(page("/ai-connector?tab=permissions"));
    const reply = (await screen.findByRole("checkbox", { name: "Reply to Mail Center emails" })) as HTMLInputElement;
    const note = screen.getByRole("checkbox", { name: "Add notes to service cases" }) as HTMLInputElement;
    expect(reply.checked).toBe(false);
    expect(note.checked).toBe(false);
    fireEvent.click(reply);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/admin/actions", { kind: "mail_reply", enabled: true }));
    await waitFor(() => expect((screen.getByRole("checkbox", { name: "Reply to Mail Center emails" }) as HTMLInputElement).checked).toBe(true));
    expect((screen.getByRole("checkbox", { name: "Allow AI actions (meetings, email)" }) as HTMLInputElement).checked).toBe(false);
  });
});

describe("AI Connector: high-risk changes wait for the person's own Approve (owner decision 2026-12-14)", () => {
  it("lists the waiting change with its before -> after, and Approve posts that one item", async () => {
    waiting = [item({ id: "mcpx_9", title: "PATCH /api/assr/42/items/5", pairs: [{ field: "qty", before: "2", after: "3" }] })];
    render(page("/ai-connector?approvals=1"));
    expect(await screen.findByText("High-risk AI changes waiting for you")).toBeTruthy();
    expect(await screen.findByText("Quantity")).toBeTruthy();
    expect(screen.getByText("High-risk")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/mcpx_9/approve"));
    expect(await screen.findByText(/Done: the ERP saved the change/)).toBeTruthy();
  });

  it("a send to a supplier: Approve makes the PDF with the ERP's own code and posts it with the approval (owner 2026-12-15)", async () => {
    waiting = [item({ id: "mcpx_7", title: "POST /api/scm/mfg-purchase-orders/po1/send-to-supplier", attach: { kind: "purchase_order", id: "po1" } })];
    render(page("/ai-connector?approvals=1"));
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/mcpx_7/approve", { pdfBase64: "JVBERi0-made-by-the-erp" }));
    expect(pdf.approvalPdf).toHaveBeenCalledWith({ kind: "purchase_order", id: "po1" });
  });

  it("shows nothing when nothing waits and the link was not followed", async () => {
    render(page());
    await screen.findByText("Your connector address");
    expect(screen.queryByText("High-risk AI changes waiting for you")).toBeNull();
  });
});

describe("AI Connector tabs (as in Hookka: Overview / Approvals / Activity / AI permissions / Alerts)", () => {
  it("the admin sees all five tabs; Activity lists what the AI did", async () => {
    render(page());
    await screen.findByText("Your connector address");
    expect(within(screen.getByRole("tablist", { name: "AI Connector sections" })).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Overview", "Approvals", "Activity", "AI permissions", "Alerts"]);
    fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
    expect(await screen.findByText(/Propose email/)).toBeTruthy();
  });

  it("staff never get the AI permissions tab, even from a link", async () => {
    api.get.mockImplementation(async (path: string) => {
      if (path === "/api/mcp-admin/me") return { ...ME, isAdmin: false };
      throw new Error(`unexpected ${path}`);
    });
    render(page("/ai-connector?tab=permissions"));
    await screen.findByText("Your connector address");
    expect(screen.queryByRole("tab", { name: "AI permissions" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe("true");
    expect(api.get).not.toHaveBeenCalledWith("/api/mcp-admin/admin/switch-plan", expect.anything());
  });

  it("an AI Connector admin without the Super Admin `*` keeps Overview and Activity but never gets AI permissions", async () => {
    superAdmin = false;
    render(page("/ai-connector?tab=permissions"));
    await screen.findByText("Your connector address");
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/mcp-admin/alerts", expect.anything()));
    expect(screen.queryByRole("tab", { name: "AI permissions" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Activity" })).toBeTruthy();
    expect(screen.getByText("Waiting for your approval")).toBeTruthy();
  });

  it("a refused switch plan (403) shows the error, never the older switches", async () => {
    planStatus = 403;
    render(page("/ai-connector?tab=permissions"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Allow AI actions (meetings, email)" })).toBeNull();
  });

  it("AI permissions uses the switch plan: one call per change, Full access asks first", async () => {
    const plan = {
      main: false,
      preset: "read",
      rows: [
        { module: "sales-orders", label: "Sales orders", group: "Sales", normal: 3, high: 1, hasHigh: true, level: "off", help: "3 normal · 1 high-risk changes" },
        { module: "@notes", label: "Service-case notes", group: "Service", normal: 1, high: 0, hasHigh: false, level: "off", help: "Add a note to a service case." },
      ],
    };
    const base = api.get.getMockImplementation();
    api.get.mockImplementation(async (path: string, opts?: unknown) => (path === "/api/mcp-admin/admin/switch-plan" ? { data: plan } : base?.(path, opts)));
    api.post.mockImplementation(async () => ({ data: { changed: 1, plan: { ...plan, main: true, preset: "custom" } } }));
    render(page("/ai-connector?tab=permissions"));
    expect(await screen.findByText(/The main switch is off\. Everyday and Full access also turn it/)).toBeTruthy();
    fireEvent.click((await screen.findAllByRole("button", { name: "Normal" }))[0]);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/admin/switch-plan", { switches: [{ module: "sales-orders", normal: true, high: false }] }));
    expect(await screen.findByText(/^Sales orders: Normal\. The main switch is now on/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Full access/ }));
    expect(api.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Yes, turn on all" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/admin/switch-plan", { preset: "full" }));
    expect(screen.queryByRole("checkbox", { name: "Allow AI actions (meetings, email)" })).toBeNull();
  });
});
