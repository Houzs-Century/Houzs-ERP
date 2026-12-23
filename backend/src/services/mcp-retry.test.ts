import { describe, expect, it } from "vitest";
import type { Env } from "../types";
import type { BulkRowResult } from "./mcp-bulk-store";
import { renumberRelays, retryChange, whyNoRetry, type RetryView } from "./mcp-retry";
import type { RouteWriteDeps, RouteWriteRequest } from "./mcp-route-writes";

const NOW = Date.parse("2026-12-22T10:00:00Z");
const PATH = "/api/scm/mfg-sales-orders/ZZTEST-1";
const single = { tier: "high", method: "PATCH", path: PATH, body: { note: "new" }, fingerprint: { note: '"old"' }, summary: "Edit ZZTEST-1\nline", company: "HOUZS", module: "sales-orders" };
const view = (over: Partial<RetryView> = {}): RetryView => ({ outcome: "failed", usedAt: "2026-12-22T09:00:00Z", expiresAt: "2026-12-23T09:00:00Z", retriedAs: "", payload: single, rows: [], ...over });
const ran = (row: number, ok: boolean): BulkRowResult => ({ row, record: `r${row}`, ok, status: ok ? 200 : 409, text: "", state: "ran", at: "2026-12-22T09:00:00Z" });
const bulk = { tier: "high", bulk: true, title: "ZZTEST move", company: "HOUZS", rows: [1, 2, 3].map((n) => ({ method: "PATCH", path: `/api/x/${n}`, body: { note: "new" }, fingerprint: { note: '"old"' }, module: "sales-orders", tier: "normal" })) };

describe("what may be sent again", () => {
  it("failed and expired changes; never one already sent again, rejected, done, a file or an undo", () => {
    expect(whyNoRetry(view(), NOW)).toBe("");
    expect(whyNoRetry(view({ outcome: "awaiting_approval", usedAt: "", expiresAt: "2026-12-22T09:59:00Z" }), NOW)).toBe("");
    expect(whyNoRetry(view({ outcome: "awaiting_approval", usedAt: "" }), NOW)).toMatch(/still waits/);
    expect(whyNoRetry(view({ retriedAs: "mcpx_2" }), NOW)).toMatch(/already sent again/);
    expect(whyNoRetry(view({ outcome: "rejected" }), NOW)).toMatch(/was rejected/);
    expect(whyNoRetry(view({ outcome: "done" }), NOW)).toMatch(/is done/);
    expect(whyNoRetry(view({ payload: { ...single, upload: { target: "grn" } } }), NOW)).toMatch(/carries a file/);
    expect(whyNoRetry(view({ payload: { ...single, undoOf: "mcpx_0" } }), NOW)).toMatch(/was an Undo/);
  });

  it("a bulk change: partly done yes, ran on every row no, running no, stopped within a day says Continue", () => {
    expect(whyNoRetry(view({ outcome: "done", payload: bulk, rows: [ran(1, true), ran(2, false), ran(3, true)] }), NOW)).toBe("");
    expect(whyNoRetry(view({ outcome: "done", payload: bulk, rows: [1, 2, 3].map((n) => ran(n, true)) }), NOW)).toMatch(/ran on every row/);
    expect(whyNoRetry(view({ outcome: "approved", payload: bulk, usedAt: "2026-12-22T09:59:00Z" }), NOW)).toMatch(/still be running/);
    expect(whyNoRetry(view({ outcome: "approved", payload: bulk }), NOW)).toMatch(/press Continue/);
  });
});

type Row = Record<string, unknown>;
function harness(stored: Row, rows: Row[] = [], opts: { live?: boolean } = {}) {
  const inserted: unknown[][] = [];
  const finished: string[] = [];
  const db = {
    prepare: (sql: string) => {
      let args: unknown[] = [];
      const st = {
        bind: (...a: unknown[]) => ((args = a), st),
        first: async () => {
          if (/SELECT user_id, token_id/.test(sql)) return stored;
          if (/FROM mcp_tokens/.test(sql)) return opts.live === false ? null : { id: stored.token_id };
          if (/SET retried_as = \? WHERE id = \? AND user_id = \? AND retried_as IS NULL/.test(sql)) {
            if (stored.retried_as) return null;
            stored.retried_as = args[0];
            return { id: args[1] };
          }
          return null;
        },
        all: async () => ({ results: /mcp_bulk_row_results/.test(sql) ? rows : [] }),
        run: async () => {
          if (/INSERT INTO mcp_pending_actions/.test(sql)) inserted.push(args);
          return { success: true };
        },
      };
      return st;
    },
  } as unknown as Env["DB"];
  const deps = { user: { id: 9, email: "zztest@houzs.test" }, now: () => NOW, audit: async () => undefined, finish: async (id: string, o: string, n: string) => void finished.push(`${id} ${o} ${n}`) } as unknown as RouteWriteDeps;
  return { db, deps, inserted, finished };
}
const storedRow = (over: Row = {}): Row => ({ user_id: 9, token_id: "mcpt_1", kind: "route", payload_json: JSON.stringify(single), summary: "s", used_at: "2026-12-22T09:00:00Z", expires_at: "2026-12-23T09:00:00Z", outcome: "failed", outcome_note: "HTTP 500", retried_as: null, ...over });
const proposeOne = async (d: RouteWriteDeps, req: RouteWriteRequest) => {
  await d.createPending({ method: req.method, path: req.path, body: req.body, beforePath: req.path, fingerprint: { note: '"now"' }, tier: "normal", module: "sales-orders", summary: "Edit" }, "sum", 1);
  return { text: "{}", isError: false, status: 200, note: "", target: "t" };
};

describe("Retry prepares a new change and writes nothing", () => {
  it("one waiting high-risk change for the same person, and only once", async () => {
    const h = harness(storedRow());
    const out = await retryChange(h.db, h.deps, "mcpx_1", proposeOne);
    expect(out).toMatchObject({ ok: true, status: 202 });
    expect(h.inserted).toHaveLength(1);
    expect(JSON.parse(String(h.inserted[0][4]))).toMatchObject({ tier: "high", path: PATH, retryOf: "mcpx_1", summary: expect.stringMatching(/may have gone through/) });
    expect(await retryChange(h.db, h.deps, "mcpx_1", proposeOne)).toMatchObject({ ok: false, text: expect.stringMatching(/already sent again/) });
    expect(h.inserted).toHaveLength(1);
  });

  it("another person's change is unknown, and a disconnected AI app cannot send again", async () => {
    expect(await retryChange(harness(storedRow({ user_id: 8 })).db, harness(storedRow()).deps, "mcpx_1", proposeOne)).toMatchObject({ ok: false, status: 404 });
    const gone = harness(storedRow(), [], { live: false });
    expect(await retryChange(gone.db, gone.deps, "mcpx_1", proposeOne)).toMatchObject({ ok: false, status: 403 });
    expect(gone.inserted).toEqual([]);
  });

  it("a job is sent again AS a job, keeping the step that opens a record", async () => {
    const job = {
      tier: "high",
      bulk: true,
      job: true,
      title: "ZZTEST complaint",
      company: "HOUZS",
      rows: [
        { method: "POST", path: "/api/assr/NEW-1", body: { complaint_issue: "ZZTEST" }, fingerprint: null, beforePath: null, module: "service-cases", tier: "normal" },
        { method: "PATCH", path: "/api/x/2", body: { note: "new" }, fingerprint: { note: '"old"' }, module: "sales-orders", tier: "normal" },
        { method: "PATCH", path: "/api/x/3", body: { note: "new" }, fingerprint: { note: '"old"' }, module: "sales-orders", tier: "normal" },
      ],
    };
    const openStep = async (d: RouteWriteDeps, req: RouteWriteRequest) => {
      const create = req.path.includes("NEW");
      await d.createPending({ method: req.method, path: req.path, body: req.body, beforePath: create ? null : req.path, fingerprint: create ? null : { note: '"now"' }, tier: "normal", module: "service-cases", summary: "Step" }, "sum", 1);
      return { text: "{}", isError: false, status: 200, note: "", target: "t" };
    };
    const h = harness(storedRow({ payload_json: JSON.stringify(job), outcome: "failed" }));
    const out = await retryChange(h.db, h.deps, "mcpx_1", openStep);
    expect(out.ok, out.text).toBe(true);
    const made = JSON.parse(String(h.inserted[0][4])) as Record<string, unknown> & { rows: { path: string }[] };
    expect(made.job).toBe(true);
    expect(made.method).toBe("JOB");
    expect(made.rows.map((r) => r.path)).toEqual(["/api/assr/NEW-1", "/api/x/2", "/api/x/3"]);
    expect(String(made.summary)).toMatch(/One piece of work in 3 steps/);
    expect(String(made.summary)).not.toMatch(/Bulk change/);
    expect(out.text).not.toMatch(/propose_change|bulk change/);
    expect(h.inserted[0][8]).toBe(3);
  });

  /* An uncertain step may already have opened the record. A bulk row is guarded by its fingerprint, so sending it
     again is safe; a create is not, and a second service case is a real one the staff must then close
     (owner 2026-12-24). */
  it("never sends an uncertain step that opens a record again, and says which to check", async () => {
    const job = {
      tier: "high",
      bulk: true,
      job: true,
      title: "ZZTEST complaint",
      company: "HOUZS",
      rows: [
        { method: "POST", path: "/api/assr/NEW-1", body: { complaint_issue: "ZZTEST" }, fingerprint: null, beforePath: null, module: "service-cases", tier: "normal" },
        { method: "PATCH", path: "/api/x/2", body: { note: "new" }, fingerprint: { note: '"old"' }, module: "sales-orders", tier: "normal" },
      ],
    };
    const saved = [{ id: "mcpx_1", row_no: 1, record: "/api/assr/NEW-1", started_at: "2026-12-22T09:00:00Z", done_at: null, ok: null, status: null, result: "" }];
    const h = harness(storedRow({ payload_json: JSON.stringify(job), outcome: "done" }), saved);
    const out = await retryChange(h.db, h.deps, "mcpx_1", proposeOne);
    expect(out.ok, out.text).toBe(true);
    const made = JSON.parse(String(h.inserted[0][4])) as { rows: { path: string }[] };
    expect(made.rows.map((r) => r.path)).toEqual(["/api/x/2"]);
    expect(out.text).toMatch(/Step 1 left out: the first try may already have opened that record/);
    expect(out.text).toMatch(/1 step is ready again/);
    expect(out.text).not.toMatch(/\brows?\b/);
  });

  it("of a bulk change only the rows that are not done go again", async () => {
    const saved = [1, 2].map((n) => ({ id: "mcpx_1", row_no: n, record: `/api/x/${n}`, started_at: "2026-12-22T09:00:00Z", done_at: "2026-12-22T09:00:01Z", ok: n === 1, status: 200, result: "" }));
    const h = harness(storedRow({ payload_json: JSON.stringify(bulk), outcome: "done" }), saved);
    const out = await retryChange(h.db, h.deps, "mcpx_1", proposeOne);
    expect(out.ok, out.text).toBe(true);
    const made = JSON.parse(String(h.inserted[0][4])) as { rows: { path: string }[]; title: string };
    expect(made.rows.map((r) => r.path)).toEqual(["/api/x/2", "/api/x/3"]);
    expect(made.title).toBe("ZZTEST move (sent again)");
  });
});

/* A step that hangs on the record an earlier step opens must be sent again pointing somewhere real, or not at
   all: a dangling {step1} would reach a write with a reference where an id should be (owner 2026-12-24). */
describe("sending a job again when one step hangs on another", () => {
  const relayJob = {
    tier: "high",
    bulk: true,
    job: true,
    title: "ZZTEST complaint",
    company: "HOUZS",
    rows: [
      { method: "POST", path: "/api/assr", body: { complaint_issue: "ZZTEST" }, fingerprint: null, beforePath: null, routeKey: "POST /api/assr", module: "service-cases", tier: "normal" },
      { method: "POST", path: "/api/assr/{step1}/transition", body: { stage: "ASSIGNED" }, fingerprint: null, beforePath: "/api/assr/{step1}", relay: { step: 1 }, routeKey: "POST /api/assr/:id/transition", module: "service-cases", tier: "normal" },
    ],
  };
  const sent = (h: ReturnType<typeof harness>): string[] => (JSON.parse(String(h.inserted[0][4])) as { rows: { path: string }[] }).rows.map((r) => r.path);
  const opens = async (d: RouteWriteDeps, req: RouteWriteRequest) => {
    const create = !/\/\d|\{step/.test(req.path.replace("/api/assr", ""));
    const parent = req.path.split("/").slice(0, 4).join("/");
    await d.createPending({ method: req.method, path: req.path, body: req.body, beforePath: create ? null : parent, fingerprint: null, tier: "normal", module: "service-cases", summary: "Step", ...(req.relay ? { relay: { step: req.relay.step } } : {}) }, "sum", 1);
    return { text: "{}", isError: false, status: 200, note: "", target: "t" };
  };

  it("puts the real number in when the step it hangs on already opened its record", async () => {
    const saved = [{ id: "mcpx_1", row_no: 1, record: "/api/assr", started_at: "2026-12-22T09:00:00Z", done_at: "2026-12-22T09:00:01Z", ok: true, status: 201, result: "", made: "41" }];
    const h = harness(storedRow({ payload_json: JSON.stringify(relayJob), outcome: "done" }), saved);
    const out = await retryChange(h.db, h.deps, "mcpx_1", opens);
    expect(out.ok, out.text).toBe(true);
    expect(sent(h)).toEqual(["/api/assr/41/transition"]);
    expect(out.text).not.toMatch(/left out/);
  });

  /* Step 1 was cut off with no result, so it is left out (it may already have opened a case). Step 2 then has
     nothing to hang on: it is left out too, never sent with a reference pointing nowhere (owner 2026-12-24). */
  it("leaves it out and says why when that step never opened a record", async () => {
    const saved = [{ id: "mcpx_1", row_no: 1, record: "/api/assr", started_at: "2026-12-22T09:00:00Z", done_at: null, ok: null, status: null, result: "" }];
    const h = harness(storedRow({ payload_json: JSON.stringify({ ...relayJob, rows: [relayJob.rows[0], relayJob.rows[1], { method: "PATCH", path: "/api/x/9", body: { note: "n" }, fingerprint: { note: '"o"' }, module: "sales-orders", tier: "normal" }] }), outcome: "done" }), saved);
    const out = await retryChange(h.db, h.deps, "mcpx_1", opens);
    expect(out.ok, out.text).toBe(true);
    expect(sent(h).some((p) => p.includes("{step"))).toBe(false);
    expect(out.text).toMatch(/Step 2 left out: it hangs on a step that is not in this card/);
  });

  /* The card is shorter than what was asked for whenever a step is refused, already holds its values, or had a
     list move under it. A reference is a POSITION, so left alone it pointed at itself: the person got a card
     whose last step could never run, after its first had really opened a service case (owner 2026-12-24). */
  it("renumbers against the card it actually builds, not against what was asked for", async () => {
    const three = {
      ...relayJob,
      rows: [
        { method: "PATCH", path: "/api/gone/1", body: { note: "n" }, fingerprint: { note: '"o"' }, module: "sales-orders", tier: "normal" },
        ...relayJob.rows.map((r) => ({ ...r, ...(r.relay ? { path: "/api/assr/{step2}/transition", beforePath: "/api/assr/{step2}", relay: { step: 2 } } : {}) })),
      ],
    };
    const refusing = async (d: RouteWriteDeps, req: RouteWriteRequest) => (req.path === "/api/gone/1" ? { text: "Not proposed: the record could not be read as you (HTTP 404)", isError: true, status: 404, note: "before-read 404", target: "t" } : opens(d, req));
    const h = harness(storedRow({ payload_json: JSON.stringify(three), outcome: "failed" }), []);
    const out = await retryChange(h.db, h.deps, "mcpx_1", refusing);
    expect(out.ok, out.text).toBe(true);
    const made = JSON.parse(String(h.inserted[0][4])) as { rows: { path: string; beforePath: string; relay?: { step: number } }[] };
    expect(made.rows.map((r) => r.path)).toEqual(["/api/assr", "/api/assr/{step1}/transition"]);
    expect(made.rows[1].beforePath).toBe("/api/assr/{step1}");
    expect(made.rows[1].relay).toEqual({ step: 1 });
  });

  it("refuses a step whose own step is not in the rebuild at all", async () => {
    const two = { ...relayJob, rows: [{ method: "PATCH", path: "/api/gone/1", body: { note: "n" }, fingerprint: { note: '"o"' }, module: "sales-orders", tier: "normal" }, { ...relayJob.rows[1], path: "/api/assr/{step1}/transition", beforePath: "/api/assr/{step1}", relay: { step: 1 } }] };
    const refusing = async (d: RouteWriteDeps, req: RouteWriteRequest) => (req.path === "/api/gone/1" ? { text: "Not proposed: the record could not be read as you (HTTP 404)", isError: true, status: 404, note: "before-read 404", target: "t" } : opens(d, req));
    const h = harness(storedRow({ payload_json: JSON.stringify(two), outcome: "failed" }), []);
    const out = await retryChange(h.db, h.deps, "mcpx_1", refusing);
    expect(out.ok).toBe(false);
    expect(out.text).toMatch(/step 1 does not open a new record/);
    expect(h.inserted).toEqual([]);
  });

  /* The renumber has to be total: a reference with no step to point at would become {step0} and reach a write.
     Retry's own lenient pass refuses such a pair before this (the test above), so the contract is held here
     directly rather than left to defend an input nothing can currently produce (owner 2026-12-24). */
  it("renumberRelays leaves no reference pointing nowhere", () => {
    const step = (at: number, hangs = 0) => ({ at, summary: "s", payload: { method: "POST", path: hangs ? `/api/assr/{step${hangs}}/transition` : "/api/assr", beforePath: hangs ? `/api/assr/{step${hangs}}` : "", ...(hangs ? { relay: { step: hangs } } : {}), summary: `POST /api/assr/{step${hangs}}` } });
    const dropped: number[] = [];
    const out = renumberRelays([step(1, 1), step(2, 1)], [5, 6, 7], dropped);
    expect(dropped).toEqual([6, 7]);
    expect(out).toEqual([]);
    const kept: number[] = [];
    const ok = renumberRelays([step(0), step(2, 1)], [5, 6, 7], kept);
    expect(kept).toEqual([]);
    expect(ok.map((r) => r.payload.path)).toEqual(["/api/assr", "/api/assr/{step1}/transition"]);
    expect(ok[1].payload.relay).toEqual({ step: 1 });
  });

  it("renumbers the reference to the step's new place when both go again", async () => {
    const three = { ...relayJob, rows: [{ method: "PATCH", path: "/api/x/0", body: { note: "n" }, fingerprint: { note: '"o"' }, module: "sales-orders", tier: "normal" }, ...relayJob.rows.map((r) => ({ ...r, ...(r.relay ? { path: "/api/assr/{step2}/transition", beforePath: "/api/assr/{step2}", relay: { step: 2 } } : {}) }))] };
    const saved = [{ id: "mcpx_1", row_no: 1, record: "/api/x/0", started_at: "2026-12-22T09:00:00Z", done_at: "2026-12-22T09:00:01Z", ok: true, status: 200, result: "" }];
    const h = harness(storedRow({ payload_json: JSON.stringify(three), outcome: "done" }), saved);
    const out = await retryChange(h.db, h.deps, "mcpx_1", opens);
    expect(out.ok, out.text).toBe(true);
    expect(sent(h)).toEqual(["/api/assr", "/api/assr/{step1}/transition"]);
  });
});
