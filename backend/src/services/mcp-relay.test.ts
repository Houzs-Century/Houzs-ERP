import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import type { AuditInput } from "./audit";
import type { DocRead } from "./mcp-get-document";
import type { ModuleSwitches, PendingAction } from "./mcp-store";
import type { BulkRowResult, BulkRun } from "./mcp-bulk-store";
import { confirmRouteAction, pathRefusal, proposeRouteChange, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import { bulkRowsOf, jobRelayLines, proposeJob, relayKeyClash, runBulkChange } from "./mcp-bulk";
import { approvalView, bulkPairs } from "./mcp-approvals";
import { createdId, relayFillRefusal, relayOf, relayParam, relayRouteRefusal, relayStepOf } from "./mcp-relay";
import { AWAITING_APPROVAL } from "./mcp-store";
import { fillRelay, matchRoute, RELAY_STANDIN, relayToken, WRITE_CATALOG } from "./mcp-route-catalog";

type Obj = Record<string, unknown>;

const PERMS = ["service_cases.write", "service_cases.create", "service_cases.manage", "sales_orders.write"];
const user = (scm = false): AuthUser =>
  ({ id: 9, email: "staff@houzs.test", name: "Staff", status: "active", position_name: "Service", permissions: PERMS, permissions_set: new Set(PERMS), page_access: scm ? { "sales-orders": "edit", sales: "edit", scm: "edit" } : {}, scm_l2_configured: true }) as unknown as AuthUser;

const ALL_ON: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }]));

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

type Answer = { status: number; body: unknown };
type Harness = {
  deps: RouteWriteDeps;
  rows: Map<string, PendingAction>;
  writes: { method: string; path: string; body: unknown }[];
  reads: string[];
  bulk: ReturnType<typeof memoryRun>;
  docs: Record<string, unknown>;
};

/** The whole real pipeline on fake wires: the catalogue, the gates, the card and the run are the product's own (owner 2026-12-24: run the code, do not read it). */
function harness(opts: { answers?: Record<string, Answer>; docs?: Record<string, unknown>; bulk?: ReturnType<typeof memoryRun>; scm?: boolean } = {}): Harness {
  const rows = new Map<string, PendingAction>();
  const writes: Harness["writes"] = [];
  const reads: string[] = [];
  const audits: AuditInput[] = [];
  const docs: Record<string, unknown> = { ...(opts.docs ?? {}) };
  const bulk = opts.bulk ?? memoryRun();
  let n = 0;
  const deps: RouteWriteDeps = {
    user: user(opts.scm === true),
    read: async (path: string): Promise<DocRead> => {
      reads.push(path);
      return Object.prototype.hasOwnProperty.call(docs, path) ? { ok: true, status: 200, value: docs[path] } : { ok: false, status: 404, message: "Not found", note: "not found" };
    },
    switches: async () => ({ master: true, modules: ALL_ON }),
    twin: async () => ({ state: "none" }), createPending: async (payload: Obj, summary: string) => {
      const id = `mcpx_${++n}`;
      rows.set(id, { id, kind: "route", payload, summary });
      return id;
    },
    finish: async () => {},
    write: async (_actionId: string, method: string, path: string, body: unknown) => {
      writes.push({ method, path, body });
      const a = opts.answers?.[`${method} ${path}`];
      if (path === "/api/assr" && !a) docs["/api/assr/41"] = { case: { id: 41, stage: "NEW" } };
      return a ?? { status: 201, body: { id: 41, assr_no: "ZZTEST-ASSR-41" } };
    },
    audit: async (e: AuditInput) => void audits.push(e),
    now: () => 1_000_000,
    approvalsUrl: () => "https://erp.example.com/ai-connector?approvals=1",
    bulk,
  } as unknown as RouteWriteDeps;
  return { deps, rows, writes, reads, bulk, docs };
}

const OPEN = { method: "POST", path: "/api/assr", body: { complaint_issue: "ZZTEST door scratched", doc_no: "ZZTEST-SO-1" } };
const MOVE = { method: "POST", path: "/api/assr/{step1}/transition", body: { stage: "ASSIGNED", note: "ZZTEST assigned" } };

const jobRows = (h: Harness): Obj[] => bulkRowsOf([...h.rows.values()].at(-1)!.payload);
const jobRow = (h: Harness): PendingAction => [...h.rows.values()].at(-1)!;

const propose = async (h: Harness, steps: unknown[] = [OPEN, MOVE]) => proposeJob(h.deps, { steps, title: "ZZTEST complaint" }, "HOUZS", proposeRouteChange);
const approve = async (h: Harness) => runBulkChange(h.deps, jobRow(h), "cli", true, confirmRouteAction);

describe("a step that hangs on the record an earlier step opens", () => {
  it("stores the step reference, never a stand-in, and reads nothing that does not exist yet", async () => {
    const h = harness();
    const out = await propose(h);
    expect(out.isError).toBe(false);
    const rows = jobRows(h);
    expect(rows.length).toBe(2);
    expect(rows[1].path).toBe("/api/assr/{step1}/transition");
    expect(rows[1].beforePath).toBe("/api/assr/{step1}");
    expect(relayStepOf(rows[1])).toBe(1);
    expect(rows[1].fingerprint).toBe(null);
    /* The stand-in matches the catalogue only. If it reached the ERP it would read some other company's record
       number 0, so prove no read and no write carried it (owner 2026-12-24). */
    expect(h.reads.some((p) => p.includes(`/${RELAY_STANDIN}`))).toBe(false);
    expect(h.reads).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it("tells the person on the card that the number does not exist yet, and promises no number", async () => {
    const h = harness();
    await propose(h);
    const card = String(jobRow(h).payload.summary);
    expect(card).toMatch(/hangs on the record step 1 opens, which does not exist yet/);
    expect(card).toMatch(/No number on this card is guessed/);
    expect(card).toMatch(/checks that record is yours to change when you click Approve/);
    /* The "could not be read" warning is for a record that exists and would not open. A record that does not
       exist yet is a different thing and must not borrow that sentence (owner 2026-12-24). */
    expect(card).not.toMatch(/what it holds now could not be read/);
    expect(card).not.toMatch(/\/api\/assr\/0/);
  });

  it("puts the ERP's own number in at Approve, and reads that record as the person before it writes", async () => {
    const h = harness();
    await propose(h);
    const out = await approve(h);
    expect(out.isError).toBe(false);
    expect(h.writes.map((w) => `${w.method} ${w.path}`)).toEqual(["POST /api/assr", "POST /api/assr/41/transition"]);
    /* The before-read the ERP asks for was not dropped to make this reachable: it moved to Approve, where the
       record exists, and it ran BEFORE the write that depends on it (owner 2026-12-24: never removed). */
    expect(h.reads).toContain("/api/assr/41");
    expect(out.text).toMatch(/all 2 steps went through/);
  });

  it("does not write the step when that record cannot be read as the person, and stops the job", async () => {
    const h = harness({ answers: { "POST /api/assr": { status: 201, body: { id: 77 } } } });
    await propose(h);
    const out = await approve(h);
    expect(h.writes.map((w) => w.path)).toEqual(["/api/assr"]);
    expect(out.text).toMatch(/could not be read again as you/);
    expect([...h.bulk.saved.values()].map((r) => r.ok)).toEqual([true, false]);
  });

  it("never guesses a number when the ERP does not say which record it opened: the step is not attempted", async () => {
    const h = harness({ answers: { "POST /api/assr": { status: 201, body: { ok: true } } } });
    await propose(h);
    const out = await approve(h);
    expect(h.writes.map((w) => w.path)).toEqual(["/api/assr"]);
    expect(out.text).toMatch(/did not say which record/);
    expect(out.text).not.toMatch(/\/api\/assr\/0/);
  });

  it("refuses an id that is not a plain id, and one that would hit a different route", async () => {
    const h = harness({ answers: { "POST /api/assr": { status: 201, body: { id: "41/9" } } } });
    await propose(h);
    const out = await approve(h);
    expect(h.writes.map((w) => w.path)).toEqual(["/api/assr"]);
    expect(out.text).toMatch(/not a plain id/);
    const step = { method: "POST", path: "/api/assr/{step1}/transition", routeKey: "POST /api/assr/:id/transition" };
    expect(relayFillRefusal(step, 1, "41")).toBe(null);
    expect(relayFillRefusal({ ...step, routeKey: "POST /api/assr/:id/items" }, 1, "41")).toMatch(/not the POST \/api\/assr\/:id\/items this step was checked/);
    expect(relayFillRefusal(step, 1, "a/b")).toMatch(/not a plain id/);
  });

  it("does not attempt the step when the step it hangs on did not go through", async () => {
    const h = harness({ answers: { "POST /api/assr": { status: 403, body: { error: "ZZTEST refused" } } } });
    await propose(h);
    const out = await approve(h);
    expect(h.writes.map((w) => w.path)).toEqual(["/api/assr"]);
    expect(out.text).toMatch(/Not attempted: step 2/);
  });

  it("knows the number again when the run was cut off between the steps and continued later", async () => {
    const bulk = memoryRun(0);
    const h = harness({ bulk });
    await propose(h);
    const first = await approve(h);
    expect(first.more).toBe(true);
    expect(h.writes.map((w) => w.path)).toEqual(["/api/assr"]);
    expect(bulk.saved.get(1)?.made).toBe("41");
    /* A later request has nothing in memory: the id has to come back from the saved step (owner 2026-12-24). */
    const second = await runBulkChange(h.deps, jobRow(h), "cli", true, confirmRouteAction);
    expect(h.writes.map((w) => w.path)).toEqual(["/api/assr", "/api/assr/41/transition"]);
    expect(second.text).toMatch(/all 2 steps went through/);
  });
});

describe("what a step reference may say", () => {
  const cases: [string, unknown[], RegExp][] = [
    ["itself", [OPEN, { ...MOVE, path: "/api/assr/{step2}/transition" }], /this step or a later one/],
    ["a later step", [{ ...MOVE, path: "/api/assr/{step3}/transition" }, OPEN, OPEN], /this step or a later one/],
    ["two steps", [OPEN, OPEN, { method: "POST", path: "/api/assr/{step1}/items/{step2}/override", body: {} }], /one \{stepN\} at most/],
    ["a misspelt reference", [OPEN, { ...MOVE, path: "/api/assr/{step}/transition" }], /not a step reference/],
  ];
  for (const [what, steps, why] of cases) {
    it(`refuses a reference to ${what}`, async () => {
      const h = harness();
      const out = await propose(h, steps);
      expect(out.isError).toBe(true);
      expect(out.text).toMatch(why);
      expect(h.writes).toEqual([]);
    });
  }

  it("refuses to hang on a step that opens no record", async () => {
    const h = harness({ docs: { "/api/assr/42": { case: { id: 42, stage: "NEW" } } } });
    const out = await propose(h, [{ method: "POST", path: "/api/assr/42/transition", body: { stage: "ASSIGNED" } }, MOVE]);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/step 1 does not open a new record/);
  });

  it("keeps a step reference out of propose_change, where it would mean nothing", async () => {
    expect(pathRefusal("/api/assr/{step1}/transition")).toMatch(/only for the steps of propose_job/);
    const h = harness();
    const out = await proposeRouteChange(h.deps, { method: "POST", path: "/api/assr/{step1}/transition", body: { stage: "ASSIGNED" }, company: "HOUZS", beforePath: null, title: null });
    expect(out.isError).toBe(true);
    expect(h.writes).toEqual([]);
  });

  it("refuses a step whose record the ERP has no page for, so the check could not be made even after Approve", async () => {
    const h = harness();
    const out = await propose(h, [{ method: "POST", path: "/api/mail-center/addresses", body: {} }, { method: "POST", path: "/api/mail-center/addresses/{step1}/aliases", body: {} }]);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/Step 2[\s\S]*no page the AI can read for this record/);
    expect(h.writes).toEqual([]);
  });

  it("refuses a step on a route that can only be shown honestly by reading the record first", () => {
    const flagged = WRITE_CATALOG.filter((r) => r.method === "POST" && /:/.test(r.path) && r.tier !== "never" && (r.review || r.replacesRows || r.listKeys || r.keepMapKeys || r.keepAsBefore));
    expect(flagged.length).toBeGreaterThan(0);
    for (const r of flagged) expect(relayRouteRefusal(r, "/api/x/{step1}", 1)).toMatch(/needs the record read before it/);
    /* The one a job may hang on: an ordinary child write with a page behind it (owner 2026-12-24). */
    expect(relayRouteRefusal(matchRoute("POST", "/api/assr/41/transition")!.route, "/api/assr/{step1}", 1)).toBe(null);
  });
});

describe("which key the new record's number comes out of", () => {
  it("is the name of the path parameter the reference stands in for, never a guess at the shape", () => {
    expect(relayParam("POST", "/api/assr/{step1}/transition", 1)).toBe("id");
    expect(relayParam("POST", "/api/scm/mfg-sales-orders/{step1}/items", 1)).toBe("docNo");
    expect(matchRoute("POST", fillRelay("/api/assr/{step1}/transition", 1, RELAY_STANDIN))?.route.path).toBe("/api/assr/:id/transition");
  });

  it("reads that key, in either spelling, and refuses an answer that names no record", () => {
    expect(createdId("id", { id: 41, assr_no: "A-41" })).toEqual({ id: "41" });
    expect(createdId("docNo", { docNo: "HC-SO-2612-001" })).toEqual({ id: "HC-SO-2612-001" });
    expect(createdId("docNo", { doc_no: "HC-SO-2612-001" })).toEqual({ id: "HC-SO-2612-001" });
    expect(createdId("id", { data: { id: 7 } })).toEqual({ id: "7" });
    expect(createdId("id", { assr_no: "A-41" })).toEqual({ why: "the ERP did not say which record it opened (no id in its answer)" });
    expect(createdId("id", { id: "" })).toEqual({ why: "the ERP did not say which record it opened (no id in its answer)" });
    expect(createdId("id", null)).toEqual({ why: "the ERP did not say which record it opened (no id in its answer)" });
  });

  it("reads a reference off a path the same way everywhere", () => {
    expect(relayOf("/api/assr/41/transition", 2)).toBe(null);
    expect(relayOf("/api/assr/{step1}/transition", 2)).toEqual({ step: 1 });
    expect(relayToken(1)).toBe("{step1}");
    expect(fillRelay("/api/assr/{step1}/transition", 1, "41")).toBe("/api/assr/41/transition");
  });
});

describe("the approval page for a job with a step that hangs on another", () => {
  it("says where the step will hang instead of showing the reference raw, and repeats it in the card's own lines", async () => {
    const h = harness();
    await propose(h);
    const payload = jobRow(h).payload;
    const pairs = bulkPairs(payload);
    expect(pairs.some((p) => p.field.includes("{step1}"))).toBe(false);
    expect(pairs.some((p) => p.field.startsWith("Step 2 on what step 1 opens: "))).toBe(true);
    expect(jobRelayLines(bulkRowsOf(payload)).join(" ")).toMatch(/^Step 2: It hangs on the record step 1 opens/);
    const view = approvalView({ id: "mcpx_1", kind: "route", payload_json: JSON.stringify(payload), summary: "s", created_at: new Date(900_000).toISOString(), expires_at: new Date(2_000_000).toISOString(), outcome: AWAITING_APPROVAL }, 1_000_000, []);
    expect(view?.lines.join("\n")).toMatch(/Step 2: It hangs on the record step 1 opens/);
    expect(view?.lines.join("\n")).not.toMatch(/\{step1\}/);
  });
});

/* Every one of these is a sentence the person reads, or a check the person is told has been made. A card that
   says something the handler does not do is the defect class this connector has been bitten by seven times
   (owner 2026-12-24), so each has its own test. */
describe("what the card may and may not say about a step that hangs on another", () => {
  it("never announces a new record for a step that hangs on one an earlier step opens", async () => {
    const h = harness();
    await propose(h);
    const card = String(jobRow(h).payload.summary);
    const step2 = card.slice(card.indexOf("Step 2:"));
    expect(step2).toMatch(/hangs on the record step 1 opens/);
    expect(step2).not.toMatch(/a new record is created in this company/);
    expect(card.slice(card.indexOf("Step 1:"), card.indexOf("Step 2:"))).toMatch(/a new record is created in this company/);
  });

  it("shows no before value for such a step, and does not call the earlier step's record a new one", async () => {
    const h = harness();
    await propose(h);
    const pairs = bulkPairs(jobRow(h).payload);
    const mine = pairs.filter((p) => p.field.startsWith("Step 2"));
    expect(mine.length).toBeGreaterThan(0);
    for (const p of mine) expect(p.before).toBe("(not read yet: step 1 opens it)");
    expect(pairs.filter((p) => p.field.startsWith("Step 1")).every((p) => p.before === "(new record)")).toBe(true);
  });

  it("writes the step's own first line in words, not with a brace in it", async () => {
    const h = harness();
    await propose(h);
    const rows = bulkRowsOf(jobRow(h).payload);
    expect(String(rows[1].rowSummary)).toBe("POST /api/assr/<the record step 1 opens>/transition");
    expect(String(rows[1].rowSummary)).not.toMatch(/\{step/);
  });

  it("refuses a step whose Approve-time read would be a list, not the record it changes", async () => {
    const h = harness();
    const out = await propose(h, [{ method: "POST", path: "/api/announcements", body: {} }, { method: "POST", path: "/api/announcements/{step1}/ack", body: {} }]);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/is not the record this step changes, so approving it would not check that record is yours/);
    expect(h.writes).toEqual([]);
  });

  it("refuses the stand-in itself as a record number, so the card's promise about it stays true", () => {
    expect(createdId("id", { id: 0 })).toEqual({ why: "the ERP answered id 0, which is the stand-in the AI uses and never a record" });
    expect(createdId("id", { id: "0" })).toEqual({ why: "the ERP answered id 0, which is the stand-in the AI uses and never a record" });
    expect(createdId("id", { id: 41 })).toEqual({ id: "41" });
  });

  it("means a plain id when it says a plain id", () => {
    const step = { method: "POST", path: "/api/assr/{step1}/transition", routeKey: "POST /api/assr/:id/transition" };
    for (const bad of ["{step1}", ":id", "4 1", "a.b", "a/b", "", "a?b", "a#b"]) expect(relayFillRefusal(step, 1, bad), bad).toMatch(/not a plain id/);
    for (const ok of ["41", "HC-SO-2612-001", "a_b"]) expect(relayFillRefusal(step, 1, ok), ok).toBe(null);
  });

  it("refuses a path where the AI cannot tell which id the reference stands for", async () => {
    const h = harness();
    const out = await propose(h, [OPEN, { method: "POST", path: "/api/assr/{step1}/notes/0/correct", body: {} }]);
    expect(out.isError).toBe(true);
    expect(h.writes).toEqual([]);
  });

  it("refuses, at propose, two steps that hang on the same step but name its record differently", async () => {
    const h = harness({ scm: true });
    const out = await propose(h, [OPEN, MOVE, { method: "POST", path: "/api/scm/mfg-sales-orders/{step1}/items", body: { itemCode: "ZZTEST-1", qty: 1 } }]);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/both hang on step 1 but name its record differently/);
    expect(h.writes).toEqual([]);
  });

  it("refuses two steps that hang on the same step but name its record differently", () => {
    expect(relayKeyClash([{ method: "POST", path: "/api/assr" }, { method: "POST", path: "/api/assr/{step1}/transition", relay: { step: 1 } }, { method: "POST", path: "/api/scm/mfg-sales-orders/{step1}/items", relay: { step: 1 } }])).toMatch(/both hang on step 1 but name its record differently \(id, docNo\)/);
    expect(relayKeyClash([{ method: "POST", path: "/api/assr" }, { method: "POST", path: "/api/assr/{step1}/transition", relay: { step: 1 } }, { method: "POST", path: "/api/assr/{step1}/items", relay: { step: 1 } }])).toBe("");
  });
});

describe("several steps on the one record step 1 opens", () => {
  const SO = "/api/scm/mfg-sales-orders";
  const order = { method: "POST", path: SO, body: { asDraft: true, customerName: "ZZTEST", phone: "0120000000", items: [{ itemCode: "ZZ", itemGroup: "others", qty: 1 }] } };
  const fair = { method: "POST", path: `${SO}/{step1}/fair`, body: { projectId: 7 } };
  const field = { method: "PATCH", path: `${SO}/{step1}`, body: { note: "ZZTEST" } };
  it("a draft order, its fair and one more field go on one card, and run in order", async () => {
    const h = harness({ scm: true, answers: { [`POST ${SO}`]: { status: 201, body: { docNo: "ZZ-SO-1" } }, [`POST ${SO}/ZZ-SO-1/fair`]: { status: 200, body: { ok: true } }, [`PATCH ${SO}/ZZ-SO-1`]: { status: 200, body: { ok: true } } }, docs: { [`${SO}/ZZ-SO-1`]: { salesOrder: { doc_no: "ZZ-SO-1", version: 1 }, items: [] } } });
    const out = await propose(h, [order, fair, field]);
    expect(out.isError, out.text).toBe(false);
    const ran = await approve(h);
    expect(h.writes.map((w) => `${w.method} ${w.path}`), ran.text).toEqual([`POST ${SO}`, `POST ${SO}/ZZ-SO-1/fair`, `PATCH ${SO}/ZZ-SO-1`]);
  });
  it("the same step twice is still refused", async () => {
    const out = await propose(harness({ scm: true }), [order, fair, fair]);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/^Step 3: /);
  });
});
