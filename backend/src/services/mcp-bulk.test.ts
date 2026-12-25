import { describe, expect, it } from "vitest";
import { BULK_MAX, BULK_TOOL, isBulkPayload, proposeBulkChange, runBulkChange } from "./mcp-bulk";
import { approvalView, bulkPairs } from "./mcp-approvals";
import { bulkRunState, bulkWeight, type BulkRowResult, type BulkRun } from "./mcp-bulk-store";
import type { PendingAction } from "./mcp-store";
import type { RouteOut, RouteWriteDeps, RouteWriteRequest } from "./mcp-route-writes";

type Created = { payload: Record<string, unknown>; summary: string };

function memoryRun(sliceMs = 60_000): BulkRun & { saved: Map<number, BulkRowResult> } {
  const saved = new Map<number, BulkRowResult>();
  return {
    saved,
    sliceMs,
    rows: async () => [...saved.values()].sort((a, b) => a.row - b.row),
    open: async () => true,
    start: async (_id, row, _total, record) => {
      if (saved.has(row)) return false;
      saved.set(row, { row, record, ok: false, status: 0, text: "", state: "uncertain", at: new Date(0).toISOString() });
      return true;
    },
    save: async (_id, r) => void saved.set(r.row, r),
  };
}

function fakeDeps(created: Created[], finished: string[] = [], bulk: BulkRun = memoryRun(), now: () => number = () => Date.now()): RouteWriteDeps {
  return {
    now,
    bulk,
    createPending: async (payload: Record<string, unknown>, summary: string) => {
      created.push({ payload, summary });
      return `mcpx_${created.length}`;
    },
    finish: async (id: string, outcome: string, note: string) => {
      finished.push(`${id} ${outcome} ${note}`);
    },
  } as unknown as RouteWriteDeps;
}

const okOut = (text: string): RouteOut => ({ text, isError: false, status: 200, note: "", target: "t" });

const proposeOne = async (deps: RouteWriteDeps, req: RouteWriteRequest): Promise<RouteOut> => {
  if (req.path.includes("BAD")) return { text: "Not proposed: ZZTEST refused", isError: true, status: 403, note: "refused", target: "t" };
  const create = req.path.includes("NEW");
  await deps.createPending(
    { method: req.method, path: req.path, body: req.body, tier: "normal", module: "sales-orders", beforePath: req.path, fingerprint: create ? null : { remark: JSON.stringify("old") } },
    `${req.method} ${req.path}`,
    1,
  );
  return okOut("{}");
};

const row = (path: string, body: Record<string, unknown> = { remark: "ZZTEST new" }) => ({ method: "PATCH", path, body });

describe("propose_bulk_change", () => {
  it("refuses an empty list, too many rows, a malformed row", async () => {
    const created: Created[] = [];
    const d = fakeDeps(created);
    expect((await proposeBulkChange(d, { changes: [] }, null, proposeOne)).status).toBe(400);
    const many = Array.from({ length: BULK_MAX + 1 }, (_, i) => row(`/api/x/${i}`));
    expect((await proposeBulkChange(d, { changes: many }, null, proposeOne)).text).toMatch(/At most 500 rows/);
    expect((await proposeBulkChange(d, { changes: [{ path: "/api/x/1" }] }, null, proposeOne)).text).toMatch(/Row 1: must be/);
    expect(created).toEqual([]);
  });

  it("names the row that was refused and stores nothing", async () => {
    const created: Created[] = [];
    const out = await proposeBulkChange(fakeDeps(created), { changes: [row("/api/x/1"), row("/api/x/BAD")] }, null, proposeOne);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/^Row 2: Not proposed/);
    expect(created).toEqual([]);
  });

  it("existing records only, one row per record", async () => {
    const d = fakeDeps([]);
    expect((await proposeBulkChange(d, { changes: [row("/api/x/NEW")] }, null, proposeOne)).text).toMatch(/existing records only/);
    expect((await proposeBulkChange(d, { changes: [row("/api/x/1"), row("/api/x/1", { remark: "b" })] }, null, proposeOne)).text).toMatch(/Row 2: .* already in this bulk change/);
  });

  it("stores ONE high-risk row holding every row, with the summary and the tool's rows count", async () => {
    const created: Created[] = [];
    const out = await proposeBulkChange(fakeDeps(created), { title: "ZZTEST move", changes: [row("/api/x/1"), row("/api/x/2")] }, "HOUZS", proposeOne);
    expect(out.isError).toBe(false);
    const body = JSON.parse(out.text) as { tier: string; rows: number; confirmationId: string; summary: string };
    expect(body).toMatchObject({ tier: "high", rows: 2 });
    expect(body.summary).toMatch(/Bulk change of 2 records: ZZTEST move/);
    const bulk = created.find((c) => c.payload.bulk === true);
    expect(created.filter((c) => c.payload.bulk === true)).toHaveLength(1);
    expect(bulk?.payload).toMatchObject({ tier: "high", method: "BULK" });
    expect((bulk?.payload.rows as unknown[]).length).toBe(2);
    expect(bulk?.summary).toBe(`${BULK_TOOL} 2 rows`);
  });
});

describe("runBulkChange", () => {
  const stored = (n: number): PendingAction => ({
    id: "mcpx_b",
    kind: "route",
    tokenId: "mcpt_zz",
    summary: "bulk",
    payload: { bulk: true, tier: "high", rows: Array.from({ length: n }, (_, i) => ({ method: "PATCH", path: `/api/x/${i + 1}`, body: {}, rowSummary: `row ${i + 1}` })) },
  });

  it("only the Approve click runs it", async () => {
    const finished: string[] = [];
    const calls: string[] = [];
    const o = await runBulkChange(fakeDeps([], finished), stored(2), "c", false, async (_d, r) => (calls.push(r.id), okOut("Done")));
    expect(o.isError).toBe(true);
    expect(o.status).toBe(403);
    expect(calls).toEqual([]);
    expect(finished[0]).toMatch(/failed/);
  });

  it("runs each row on its own id; a failed row is skipped and the rest go on (207)", async () => {
    const finished: string[] = [];
    const calls: string[] = [];
    const confirmOne = async (_d: RouteWriteDeps, r: PendingAction): Promise<RouteOut> => {
      calls.push(r.id);
      return r.id.endsWith(".r2") ? { text: "Not done: the record changed since this was proposed (remark).", isError: true, status: 409, note: "stale", target: "t" } : okOut("Done: the ERP saved the change.");
    };
    const o = await runBulkChange(fakeDeps([], finished), stored(3), "c", true, confirmOne, undefined);
    expect(calls).toEqual(["mcpx_b.r1", "mcpx_b.r2", "mcpx_b.r3"]);
    expect(o.status).toBe(207);
    expect(o.isError).toBe(false);
    expect(o.text).toMatch(/Partly done: 2 of 3 rows changed/);
    expect(o.text).toMatch(/row 2 \/api\/x\/2 \(the record changed/);
    expect(finished).toEqual(["mcpx_b done 2 of 3 rows changed"]);
  });

  it("when no row changes, the run reports not done", async () => {
    const o = await runBulkChange(fakeDeps([], []), stored(2), "c", true, async () => ({ text: "Not done: no.", isError: true, status: 403, note: "", target: "t" }));
    expect(o).toMatchObject({ isError: true, status: 403 });
    expect(o.text).toMatch(/^Not done: 0 of 2/);
  });

  it("a row that throws is reported as not known, never as refused, and the others run", async () => {
    const o = await runBulkChange(fakeDeps([], []), stored(2), "c", true, async (d, r) => {
      if (r.id.endsWith(".r1")) {
        await d.write(r.id, "PATCH", "/api/zz", {}, null);
        throw new Error("boom");
      }
      return okOut("Done");
    });
    expect(o.status).toBe(207);
    expect(o.text).toMatch(/Not known whether these were saved, check each in the ERP: row 1 /);
    expect(o.text).not.toMatch(/boom|Not done/);
  });

  it("a row that throws before anything was sent is not done, never not known", async () => {
    const o = await runBulkChange(fakeDeps([], []), stored(2), "c", true, async (_d, r) => {
      if (r.id.endsWith(".r1")) throw new Error("boom");
      return okOut("Done");
    });
    expect(o.text).toMatch(/Not done: row 1 .*before anything was sent/);
    expect(o.text).not.toMatch(/Not known|boom/);
  });
});

describe("a long bulk change runs in parts (Hookka #1827)", () => {
  const five: PendingAction = {
    id: "mcpx_b",
    kind: "route",
    tokenId: "mcpt_zz",
    summary: "bulk",
    payload: { bulk: true, tier: "high", rows: Array.from({ length: 5 }, (_, i) => ({ method: "PATCH", path: `/api/x/${i + 1}`, body: {}, rowSummary: `row ${i + 1}` })) },
  };

  it("stops at the time limit, goes on from the next row, and runs no row twice", async () => {
    const run = memoryRun(1000);
    const finished: string[] = [];
    const calls: string[] = [];
    let t = Date.parse("2026-12-22T00:00:00Z");
    const deps = fakeDeps([], finished, run, () => t);
    const confirmOne = async (_d: RouteWriteDeps, r: PendingAction): Promise<RouteOut> => {
      calls.push(r.id);
      t += 600;
      return okOut("Done");
    };
    const first = await runBulkChange(deps, five, "c", true, confirmOne);
    expect(first).toMatchObject({ more: true, status: 202, isError: false });
    expect(calls).toHaveLength(2);
    expect(finished).toEqual([]);
    expect(await runBulkChange(deps, five, "c", true, confirmOne)).toMatchObject({ more: true });
    const last = await runBulkChange(deps, five, "c", true, confirmOne);
    expect(last.more).toBeUndefined();
    expect(last.status).toBe(200);
    expect(calls).toEqual(["mcpx_b.r1", "mcpx_b.r2", "mcpx_b.r3", "mcpx_b.r4", "mcpx_b.r5"]);
    expect(finished).toEqual(["mcpx_b done 5 of 5 rows changed"]);
  });

  it("a row whose request was cut off is never run again and is reported as not certain", async () => {
    const run = memoryRun();
    await run.start("mcpx_b", 3, 5, "/api/x/3");
    const calls: string[] = [];
    const o = await runBulkChange(fakeDeps([], [], run), five, "c", true, async (_d, r) => (calls.push(r.id), okOut("Done")));
    expect(calls).not.toContain("mcpx_b.r3");
    expect(o.text).toMatch(/Partly done: 4 of 5/);
  });

  it("without a place to keep the results nothing runs", async () => {
    const calls: string[] = [];
    const deps = { ...fakeDeps([]), bulk: undefined } as RouteWriteDeps;
    expect(await runBulkChange(deps, five, "c", true, async (_d, r) => (calls.push(r.id), okOut("Done")))).toMatchObject({ isError: true, status: 500 });
    expect(calls).toEqual([]);
  });

  it("counts ten rows as one action, and a run with no movement for five minutes as stopped", () => {
    expect([1, 10, 11, 500].map(bulkWeight)).toEqual([1, 1, 2, 50]);
    const used = "2026-12-22T00:00:00Z";
    expect(bulkRunState(used, [], Date.parse("2026-12-22T00:04:00Z"))).toBe("running");
    expect(bulkRunState(used, [], Date.parse("2026-12-22T00:06:00Z"))).toBe("stopped");
  });
});

describe("approval view of a bulk change", () => {
  const payload = {
    bulk: true,
    tier: "high",
    method: "BULK",
    module: "sales-orders",
    summary: "Bulk change: ZZTEST (2 rows).\nline",
    rows: [
      { path: "/api/scm/mfg-sales-orders/ZZ-1", body: { remark: "new" }, fingerprint: { remark: JSON.stringify("old") } },
      { path: "/api/scm/mfg-sales-orders/ZZ-2", body: { remark: "new2" }, fingerprint: { remark: JSON.stringify("old2") } },
    ],
  };
  const dbRow = { id: "mcpx_b", kind: "route", payload_json: JSON.stringify(payload), summary: "s", created_at: "2026-12-18T00:00:00Z", expires_at: "2026-12-19T00:00:00Z", used_at: null, outcome: "awaiting_approval", outcome_note: "" };

  it("lists every row before -> after and is a normal high-risk approval row", () => {
    expect(isBulkPayload(payload)).toBe(true);
    expect(bulkPairs(payload).map((p) => [p.field, p.before, p.after])).toEqual([
      ["Row 1 ZZ-1: remark", "old", "new"],
      ["Row 2 ZZ-2: remark", "old2", "new2"],
    ]);
    const v = approvalView(dbRow, Date.parse("2026-12-18T01:00:00Z"));
    expect(v).toMatchObject({ state: "waiting", tier: "high", title: "Bulk change: ZZTEST (2 rows)." });
    expect(v?.pairs).toHaveLength(2);
  });
});
