import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));
vi.mock("./aiApprovalPdf", () => ({ approvalPdf: vi.fn(async () => "pdf") }));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { AiApprovals, leftText, type ApprovalItem } from "./AiConnectorApprovals";
import { bulkSheetRows } from "./aiApprovalExcel";
import { MobileAiApprovals } from "../mobile/MobileAiApprovals";
import { destinationScreen } from "../mobile/MobileApp";

const item = (over: Partial<ApprovalItem>): ApprovalItem => ({
  id: "mcpx_1",
  state: "waiting",
  title: "Edit ZZTEST-SO-1",
  module: "sales-orders",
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
  vi.resetAllMocks();
  DELEGATED = [];
});

it.each([["desktop", () => <AiApprovals focus={false} />], ["phone", () => <MobileAiApprovals onBack={() => undefined} />]] as const)("%s: an error after sending is badged not known, never refused", async (_n, page) => {
  const items = [item({ id: "mcpx_5", state: "failed", decidedAt: "2026-12-17T02:00:00Z", result: "HTTP 500" })];
  api.get.mockImplementation(async (path: string) => ({ items: path.includes("state=") ? items : [], counts: { waiting: 1, done: 0, rejected: 0, expired: 0 } }));
  render(wrap(page()));
  expect(await screen.findByText("Not known, check it")).toBeTruthy();
  expect(screen.queryByText(/refused/i)).toBeNull();
});

describe("Approvals page (desktop)", () => {
  it("Waiting: before -> after per field, risk, module, company, time left, Approve / Reject", async () => {
    render(wrap(<AiApprovals focus={false} />));
    expect(await screen.findByText("ZZTEST old")).toBeTruthy();
    expect(screen.getByText("ZZTEST new")).toBeTruthy();
    expect(screen.getByText("High-risk")).toBeTruthy();
    expect(screen.getByText("Sales orders")).toBeTruthy();
    expect(screen.getByText(/Expires \d{4}\/\d\d\/\d\d \d\d:\d\d, in 1 h 30 min/)).toBeTruthy();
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
    expect(screen.getByText(/The record had changed or is locked\./)).toBeTruthy();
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
    api.post.mockImplementation(async (_url: string, body: { ids: string[] }) => ({ results: [body.ids[0] === "mcpx_1" ? { id: "mcpx_1", ok: true, done: true, message: "Done." } : { id: "mcpx_3", ok: false, done: false, message: "Not done: the record changed." }], done: 0, total: 1 }));
    render(wrap(<AiApprovals focus />));
    fireEvent.click(await screen.findByRole("button", { name: "Approve all (2)" }));
    expect(api.post).not.toHaveBeenCalled();
    expect(screen.getByText(/Approve 2 changes at once\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes, approve 2" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/bulk", { ids: ["mcpx_3"], decision: "approve" }));
    expect(api.post.mock.calls.map((c) => c[1].ids)).toEqual([["mcpx_1"], ["mcpx_3"]]);
    expect(await screen.findByText("Approved and done: 1 of 2.")).toBeTruthy();
    expect(screen.getByText(/Not done: the record changed\./)).toBeTruthy();
  });

  it("phone: Reject all, Cancel posts nothing", async () => {
    api.post.mockResolvedValue({ results: [{ id: "x", ok: true, done: false, message: "Rejected." }], done: 1, total: 1 });
    render(wrap(<MobileAiApprovals onBack={() => undefined} />));
    fireEvent.click(await screen.findByRole("button", { name: "Reject all (2)" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reject all (2)" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, reject 2" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/bulk", { ids: ["mcpx_3"], decision: "reject" }));
    expect(await screen.findByText("Rejected: 2 of 2.")).toBeTruthy();
  });

  it.each([
    ["desktop", <AiApprovals key="d" focus />],
    ["phone", <MobileAiApprovals key="m" onBack={() => undefined} />],
  ])("%s: only the ticked change is approved; Select all ticks every one", async (_n, page) => {
    api.post.mockResolvedValue({ results: [{ id: "mcpx_3", ok: true, done: true, message: "Done." }], done: 1, total: 1 });
    render(wrap(page));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
    expect(screen.getByRole("button", { name: "Approve selected (2)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Edit ZZTEST-SO-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Approve selected (1)" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, approve 1" }));
    expect(await screen.findByText("Approved and done: 1 of 1.")).toBeTruthy();
    expect(api.post.mock.calls).toEqual([["/api/mcp-admin/me/approvals/bulk", { ids: ["mcpx_3"], decision: "approve" }]]);
  });

  it("a refused row no longer stops the run: every selected row is tried (owner 2026-12-25)", async () => {
    api.post.mockResolvedValue({ results: [{ id: "mcpx_1", ok: false, done: false, message: "Not done: this lorry has reached the limit of its load." }], done: 0, total: 1 });
    render(wrap(<AiApprovals focus />));
    fireEvent.click(await screen.findByRole("button", { name: "Approve all (2)" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, approve 2" }));
    expect(await screen.findByText("Approved and done: 0 of 2.")).toBeTruthy();
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it("module filter narrows what Approve all covers; a long list shows closed rows, 50 at a time", async () => {
    LISTS.waiting = Array.from({ length: 60 }, (_, i) => item({ id: `mcpx_n${i}`, title: `Edit ZZTEST-${i}`, module: i < 2 ? "assr" : "sales-orders" }));
    render(wrap(<AiApprovals focus />));
    expect(await screen.findByText("Edit ZZTEST-49")).toBeTruthy();
    expect(screen.queryByText("Edit ZZTEST-50")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit ZZTEST-0" }));
    expect(screen.getByRole("table")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show more (10 left)" }));
    expect(screen.getByText("Edit ZZTEST-59")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Module" }), { target: { value: "assr" } });
    expect(screen.getByRole("button", { name: "Approve all (2)" })).toBeTruthy();
  });

  it("a refused Approve says why on that change's own card as well", async () => {
    api.post.mockRejectedValue(new Error("Not done: the record changed since it was proposed."));
    render(wrap(<AiApprovals focus />));
    fireEvent.click((await screen.findAllByRole("button", { name: "Approve" }))[1]);
    expect(await screen.findAllByText("Not done: the record changed since it was proposed.")).toHaveLength(2);
  });

  it("one waiting item: no bulk buttons", async () => {
    LISTS.waiting = [item({})];
    render(wrap(<AiApprovals focus />));
    await screen.findByText("ZZTEST old");
    expect(screen.queryByRole("button", { name: /Approve all/ })).toBeNull();
  });

  it("a change where the person types the PIN: Approve waits for it, it is never ticked for a batch, and it is sent with the Approve (owner 2026-12-22)", async () => {
    LISTS.waiting = [item({ id: "mcpx_pin", title: "Set the PIN for ZZTEST cashier", pairs: [], lines: ["Company: HOUZS"], typed: { key: "pin", label: "The PIN", rule: "^[0-9]{4,6}$" } }), item({ id: "mcpx_2" })];
    api.post.mockResolvedValue({ ok: true, message: "Done." });
    render(wrap(<AiApprovals focus />));
    await screen.findByText("Set the PIN for ZZTEST cashier");
    const approve = screen.getAllByRole("button", { name: "Approve" })[0];
    expect((approve as HTMLButtonElement).disabled, "nothing to approve until the PIN is typed").toBe(true);
    expect(screen.queryByRole("checkbox", { name: /Select Set the PIN/ }), "never ticked for an Approve all").toBeNull();
    fireEvent.change(screen.getByLabelText(/The PIN, typed by you/), { target: { value: "4321" } });
    await waitFor(() => expect((screen.getAllByRole("button", { name: "Approve" })[0] as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getAllByRole("button", { name: "Approve" })[0]);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/mcpx_pin/approve", { typed: "4321" }));
  });
});

describe("approving for someone who is away", () => {
  it("their waiting change is tagged with their name; a blocked one shows no values and only Reject", async () => {
    DELEGATED = [
      item({ id: "mcpx_d1", title: "Edit ZZTEST-SO-9", forOwner: { id: 41, name: "ZZTEST Boss" }, pairs: [{ field: "unit_cost", before: "hidden (no access)", after: "hidden (no access)" }] }),
      item({ id: "mcpx_d2", title: "Approve ZZTEST case", forOwner: { id: 41, name: "ZZTEST Boss" }, pairs: [], blocked: 'the permission "Approve service cost" (Service Cases)', valuesHidden: true }),
    ];
    api.post.mockResolvedValue({ ok: true, done: true, message: "Done for ZZTEST Boss." });
    render(wrap(<AiApprovals focus={false} />));
    expect(await screen.findByText("Waiting for people you approve for")).toBeTruthy();
    expect(screen.getAllByText("For ZZTEST Boss")).toHaveLength(2);
    expect(screen.getAllByText("hidden (no access)")).toHaveLength(2);
    expect(screen.getByText(/it needs the permission "Approve service cost" \(Service Cases\)/)).toBeTruthy();
    const approves = screen.getAllByRole("button", { name: "Approve" });
    expect(approves).toHaveLength(2);
    fireEvent.click(approves[1]);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/delegated/mcpx_d1/approve"));
  });
});

describe("a large bulk change", () => {
  const bulkItem = (over: Partial<ApprovalItem>) =>
    item({
      id: "mcpx_b",
      title: "Change 3 records",
      pairs: [1, 2, 3].map((n) => ({ field: `Row ${n} SO-${n}: remark`, before: "a", after: "b" })),
      bulk: { total: 3, done: 0, failed: 0, uncertain: 0, left: 3, rows: [] },
      ...over,
    });
  afterEach(() => {
    LISTS.waiting = [item({})];
    LISTS.expired = [];
  });

  it("Approve asks for part after part until every row has run, and a second click meanwhile sends nothing", async () => {
    LISTS.waiting = [bulkItem({})];
    let release: (v: unknown) => void = () => undefined;
    api.post
      .mockResolvedValueOnce({ ok: true, done: false, more: true, message: "1 of 3 rows have run so far." })
      .mockImplementationOnce(() => new Promise((r) => (release = r)));
    render(wrap(<AiApprovals focus />));
    const approve = await screen.findByRole("button", { name: "Approve" });
    fireEvent.click(approve);
    fireEvent.click(approve);
    expect(await screen.findAllByText("Approving. 1 of 3 rows have run so far. Keep this page open.")).toHaveLength(2);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("1");
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    release({ ok: true, done: true, more: false, message: "Done: 3 of 3 rows changed." });
    expect(await screen.findByText("Done: 3 of 3 rows changed.")).toBeTruthy();
    expect(api.post.mock.calls.map((c) => c[0])).toEqual(["/api/mcp-admin/me/approvals/mcpx_b/approve", "/api/mcp-admin/me/approvals/mcpx_b/continue"]);
  });

  it("no row moves between two parts: it stops asking and says when to press Continue", async () => {
    LISTS.waiting = [bulkItem({})];
    api.post.mockResolvedValue({ ok: true, done: false, more: true, message: "1 of 3 rows have run so far." });
    render(wrap(<AiApprovals focus />));
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(await screen.findAllByText(/One row is still being worked on\. Press Continue in 5 minutes\./)).toHaveLength(2);
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["desktop", <AiApprovals key="d" focus />],
    ["phone", <MobileAiApprovals key="m" onBack={() => undefined} />],
  ])("%s: stopped part way shows how far, the refused row, and Continue", async (_n, page) => {
    LISTS.waiting = [bulkItem({ state: "stopped", canContinue: true, bulk: { total: 3, done: 1, failed: 1, uncertain: 0, left: 1, rows: [{ row: 1, ok: true, text: "" }, { row: 2, ok: false, text: "The record changed." }] } })];
    api.post.mockResolvedValue({ ok: true, done: true, more: false, message: "Partly done: 2 of 3 rows changed." });
    render(wrap(page));
    expect(await screen.findByText("Stopped part way")).toBeTruthy();
    expect(screen.getByText("1 of 3 rows done, 1 refused, 1 not run")).toBeTruthy();
    expect(screen.getByText("Row 2: The record changed.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue (1 left)" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Partly done: 2 of 3 rows changed.");
    expect(api.post).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/mcpx_b/continue");
  });

  it("expired changes: Retry all sends each one again and nothing else", async () => {
    LISTS.expired = [bulkItem({ id: "mcpx_e1", state: "expired", canRetry: true }), item({ id: "mcpx_e2", state: "expired", canRetry: true }), item({ id: "mcpx_e3", state: "expired" })];
    api.post.mockResolvedValue({ ok: true, message: "It is ready again." });
    render(wrap(<AiApprovals focus />));
    fireEvent.click(await screen.findByRole("tab", { name: /^Expired/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry all (2)" }));
    expect(await screen.findByText("2 of 2 are ready again. Look under Waiting and press Approve.")).toBeTruthy();
    expect(api.post.mock.calls.map((c) => c[0])).toEqual(["/api/mcp-admin/me/approvals/mcpx_e1/retry", "/api/mcp-admin/me/approvals/mcpx_e2/retry"]);
  });

  it("Excel: one line per changed field with its row, record and result", () => {
    expect(bulkSheetRows(bulkItem({}))[1]).toEqual([1, "SO-1", "Remark", "a", "b"]);
    const ran = bulkSheetRows(bulkItem({ bulk: { total: 3, done: 1, failed: 1, uncertain: 0, left: 1, rows: [{ row: 1, ok: true, text: "" }, { row: 2, ok: false, text: "Refused" }] } }));
    expect(ran.map((r) => r[5])).toEqual(["Result", "Done", "Refused", "Not run"]);
  });
});
