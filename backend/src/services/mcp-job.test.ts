import { describe, expect, it } from "vitest";
import { JOB_MAX, JOB_PARTIAL_LINES, cannotBeUndone, isJobPayload, jobOutcome, jobPayload, jobTierOf, proposeJob, runBulkChange, jobUndoLines, undoNote, whyNoUndo } from "./mcp-bulk";
import { approvalView, bulkPairs } from "./mcp-approvals";
import { needsErpApproval } from "./mcp-route-writes";
import { ROUTE_TOOLS } from "./mcp-route-tools";
import { actionWeight } from "./mcp-bulk-store";
import type { BulkRowResult, BulkRun } from "./mcp-bulk-store";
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

function fakeDeps(created: Created[], finished: string[] = [], bulk: BulkRun = memoryRun()): RouteWriteDeps {
  return {
    now: () => Date.now(),
    bulk,
    createPending: async (payload: Record<string, unknown>, summary: string) => {
      created.push({ payload, summary });
      return `mcpx_${created.length}`;
    },
    finish: async (id: string, outcome: string, note: string) => void finished.push(`${id} ${outcome} ${note}`),
  } as unknown as RouteWriteDeps;
}

const proposeOne = async (deps: RouteWriteDeps, req: RouteWriteRequest): Promise<RouteOut> => {
  if (req.path.includes("BAD")) return { text: "Not proposed: ZZTEST refused", isError: true, status: 403, note: "refused", target: "t" };
  const create = req.path.includes("NEW");
  await deps.createPending(
    {
      method: req.method,
      path: req.path,
      body: req.body,
      tier: req.path.includes("HIGH") ? "high" : "normal",
      module: "service-cases",
      beforePath: create ? null : req.path,
      fingerprint: create ? null : { remark: JSON.stringify("old") },
    },
    `${req.method} ${req.path}`,
    1,
  );
  return { text: "{}", isError: false, status: 200, note: "", target: "t" };
};

const step = (path: string, body: Record<string, unknown> = { remark: "ZZTEST new" }) => ({ method: "PATCH", path, body });
const parse = (out: RouteOut) => JSON.parse(out.text) as Record<string, unknown>;

describe("propose_job: one card for one piece of work", () => {
  it("needs two or more steps and at most JOB_MAX, and stores nothing when refused", async () => {
    const created: Created[] = [];
    const d = fakeDeps(created);
    expect((await proposeJob(d, { steps: [] }, null, proposeOne)).status).toBe(400);
    expect((await proposeJob(d, { steps: [step("/api/x/1")] }, null, proposeOne)).text).toMatch(/two or more steps/);
    const many = Array.from({ length: JOB_MAX + 1 }, (_, i) => step(`/api/x/${i}`));
    expect((await proposeJob(d, { steps: many }, null, proposeOne)).text).toMatch(new RegExp(`At most ${JOB_MAX} steps`));
    expect(created).toEqual([]);
  });

  it("names the refused step with the word Step, not Row", async () => {
    const created: Created[] = [];
    const out = await proposeJob(fakeDeps(created), { steps: [step("/api/x/1"), step("/api/x/BAD")] }, null, proposeOne);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/^Step 2: Not proposed/);
    expect(created).toEqual([]);
  });

  it("lets a step open a new record, which a bulk change refuses", async () => {
    const created: Created[] = [];
    const out = await proposeJob(fakeDeps(created), { steps: [{ method: "POST", path: "/api/assr/NEW", body: { complaint_issue: "ZZTEST" } }, step("/api/x/1")] }, null, proposeOne);
    expect(out.isError).toBe(false);
    expect(out.text).not.toMatch(/existing records only/);
    const job = created.at(-1)!.payload;
    expect(isJobPayload(job)).toBe(true);
    expect((job.rows as unknown[]).length).toBe(2);
  });

  it("refuses two steps on one record, and says why in a job's words", async () => {
    const out = await proposeJob(fakeDeps([]), { steps: [step("/api/x/1"), step("/api/x/1", { remark: "b" })] }, null, proposeOne);
    expect(out.text).toMatch(/^Step 2: .* already changed by an earlier step/);
    expect(out.text).toMatch(/before value the earlier step has already changed/);
  });

  it("stores ONE row holding every step, with the steps numbered as steps", async () => {
    const created: Created[] = [];
    const out = await proposeJob(fakeDeps(created), { steps: [step("/api/x/1"), step("/api/x/2")] }, null, proposeOne);
    expect(created.filter((c) => isJobPayload(c.payload))).toHaveLength(1);
    const job = created.find((c) => isJobPayload(c.payload))!;
    expect(job.payload.summary).toMatch(/Step 1: PATCH \/api\/x\/1/);
    expect(job.payload.summary).toMatch(/Step 2: PATCH \/api\/x\/2/);
    expect(parse(out).steps).toBe(2);
  });
});

describe("one card, one tier", () => {
  it("is always high, and names the highest step as the reason when there is one", () => {
    expect(jobTierOf(["normal", "normal"]).tier).toBe("high");
    expect(jobTierOf(["normal", "normal"]).reason).toMatch(/2 records changed by one card/);
    expect(jobTierOf(["normal", "high"]).tier).toBe("high");
    expect(jobTierOf(["high", "normal"]).reason).toMatch(/one of its steps is high-risk/);
  });

  it("stores high even when every step is an ordinary change", async () => {
    const created: Created[] = [];
    const d = fakeDeps(created);
    await proposeJob(d, { steps: [step("/api/x/1"), step("/api/x/2")] }, null, proposeOne);
    expect(created.at(-1)!.payload.tier).toBe("high");
    expect(created.at(-1)!.payload.summary).toMatch(/risk: high/);
  });

  it("needsErpApproval says yes for a job of ordinary steps, so it can never run from the chat", () => {
    const rowOf = (payload: Record<string, unknown>): PendingAction => ({ id: "mcpx_1", kind: "route", payload, summary: "s" }) as unknown as PendingAction;
    const two = jobPayload(
      [
        { payload: { method: "POST", path: "/api/assr", body: {}, tier: "normal" }, summary: "a" },
        { payload: { method: "POST", path: "/api/assr/run-escalation", body: {}, tier: "normal" }, summary: "b" },
      ],
      "two ordinary steps",
      null,
    );
    expect(needsErpApproval(rowOf(two))).toBe(true);
  });

  it("weighs one per step, so a job is never a cheaper way to write than doing the steps one by one", () => {
    const four = jobPayload([1, 2, 3, 4].map((n) => ({ payload: { method: "PATCH", path: `/api/x/${n}`, body: {}, tier: "normal" }, summary: `s${n}` })), "four", null);
    expect(actionWeight(four)).toBe(4);
    expect(actionWeight({ bulk: true, rows: Array.from({ length: 40 }, () => ({})) })).toBe(4);
  });
});

describe("what the card says about a step that does not go through", () => {
  it("never calls it all-or-nothing, and never promises every step can be put back", () => {
    const lines = JOB_PARTIAL_LINES.join("\n");
    expect(lines).toMatch(/NOT all-or-nothing/);
    expect(lines).toMatch(/STAY DONE/);
    expect(lines).toMatch(/nothing is quietly rolled back/);
    expect(lines).toMatch(/the job STOPS there/);
    expect(lines).toMatch(/not attempted/);
    expect(lines).toMatch(/marked below with the reason/);
    expect(lines).not.toMatch(/each can be undone/);
  });

  it("marks the steps undoPlanFor could never put back, and leaves a field edit unmarked", () => {
    const opens = { method: "POST", path: "/api/assr", beforePath: "" };
    const blind = { method: "PATCH", path: "/api/x/1", beforePath: "" };
    /* The mark must agree with undoPlanFor, which refuses a reviewed or several-part route outright: PATCH
       /api/assr/:id replacesRows, so the "assign a technician" step of the owner's own complaint job can never
       be put back and MUST carry the mark. An earlier copy of the rule marked only creates and left 40 of the
       323 editable routes wrongly unmarked (owner 2026-12-24). */
    const reviewed = { method: "PATCH", path: "/api/assr/41", beforePath: "/api/assr/41", body: { status: "OPEN" } };
    const plainEdit = { method: "PUT", path: "/api/hr/punch-settings", beforePath: "/api/hr/punch-settings", body: { grace: 5 } };
    expect(cannotBeUndone(opens)).toBe(true);
    expect(cannotBeUndone(blind)).toBe(true);
    expect(cannotBeUndone(reviewed)).toBe(true);
    expect(cannotBeUndone(plainEdit)).toBe(false);
    expect(undoNote(opens)).toMatch(/opens a record or sends something out: this step can NEVER be put back/);
    expect(undoNote(reviewed)).toMatch(/changes lines, or the ERP reviews it/);
    expect(undoNote(plainEdit)).toBe("");
    expect(undoNote(blind)).toMatch(/NEVER be put back/);
  });

  it("puts that mark on the card's own step line", async () => {
    const created: Created[] = [];
    await proposeJob(fakeDeps(created), { steps: [{ method: "POST", path: "/api/assr/NEW", body: { complaint_issue: "ZZTEST" } }, step("/api/x/1")] }, null, proposeOne);
    const summary = String(created.at(-1)!.payload.summary);
    expect(summary).toMatch(/Step 1: .*NEVER be put back through the AI/);
    expect(summary.split("\n").find((l) => l.startsWith("Step 2:"))).toMatch(/NEVER be put back/);
  });

  /* The one catalogue route whose only reason is `sends`: moving a Delivery Order to LOADED emails it to the
     customer, and an email that has left can never be put back. The same route at a status that sends nothing
     stays undoable, so the mark follows the BODY, not just the path (owner 2026-12-24). */
  it("marks a step that sends something out, and only at a status that sends", () => {
    const path = "/api/scm/delivery-orders-mfg/7/status";
    const sends = { method: "PATCH", path, beforePath: path, body: { status: "LOADED" } };
    const quiet = { method: "PATCH", path, beforePath: path, body: { status: "PACKED" } };
    expect(whyNoUndo(sends)).toMatch(/sends something out to the customer or supplier/);
    expect(cannotBeUndone(sends)).toBe(true);
    expect(whyNoUndo(quiet)).toBe("");
    expect(jobUndoLines([quiet, sends])).toEqual([expect.stringMatching(/^Step 2 can NEVER be put back.*sends something out/)]);
  });

  it("says why two of the same new record are refused without claiming a before value exists", async () => {
    const created: Created[] = [];
    const out = await proposeJob(fakeDeps(created), { steps: [{ method: "POST", path: "/api/assr/NEW", body: { complaint_issue: "A" } }, { method: "POST", path: "/api/assr/NEW", body: { complaint_issue: "B" } }] }, null, proposeOne);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/this job already opens a .* record/);
    expect(out.text).not.toMatch(/before value the earlier step has already changed/);
    expect(created).toEqual([]);
  });

  it("the propose summary carries those same lines to the person", async () => {
    const created: Created[] = [];
    await proposeJob(fakeDeps(created), { steps: [step("/api/x/1"), step("/api/x/2")] }, null, proposeOne);
    for (const l of JOB_PARTIAL_LINES) expect(created.at(-1)!.payload.summary).toContain(l);
  });

  it("never claims nothing changed when a step started and no result came back", () => {
    const out = jobOutcome(2, [{ row: 1, record: "/api/assr/41", ok: false, status: 0, text: "", state: "uncertain", at: new Date(0).toISOString() }]);
    expect(out.text).not.toMatch(/Nothing was changed/);
    expect(out.text).toMatch(/No step is known to have gone through, of 2\./);
    expect(out.text).toMatch(/Started but no clear result came back, so it may or may not have gone through: step 1/);
    expect(out.text).toMatch(/Check that record in the ERP/);
    expect(out.text).not.toMatch(/\(\)/);
    expect(out.status).toBe(207);
  });

  it("the outcome names the done steps, the failed step's own reason, and never says the job failed", () => {
    const rows: BulkRowResult[] = [
      { row: 1, record: "/api/assr", ok: true, status: 201, text: "Done", state: "ran", at: "" },
      { row: 2, record: "/api/x/2", ok: true, status: 200, text: "Done", state: "ran", at: "" },
      { row: 3, record: "/api/x/3", ok: false, status: 409, text: "Not done: the record changed since this was proposed (remark).", state: "ran", at: "" },
    ];
    const out = jobOutcome(4, rows);
    expect(out.done).toBe(2);
    expect(out.status).toBe(207);
    expect(out.text).toMatch(/2 of 4 steps went through/);
    expect(out.text).toMatch(/Done and NOT rolled back: steps 1, 2/);
    expect(out.text).toMatch(/opened a record or sent something cannot be put back through the AI/);
    expect(out.text).not.toMatch(/each can still be undone/);
    expect(out.text).toMatch(/step 3 .*the record changed since this was proposed/);
    expect(out.text).toMatch(/Not attempted: step 4/);
    expect(out.text).not.toMatch(/job failed|all-or-nothing|rolled back\./i);
  });

  it("says plainly that nothing changed when no step went through", () => {
    const out = jobOutcome(2, [{ row: 1, record: "/api/x/1", ok: false, status: 403, text: "Not done: you may not", state: "ran", at: "" }]);
    expect(out.text).toMatch(/^Not done: no step went through\. Nothing was changed\./);
    expect(out.done).toBe(0);
  });
});

describe("the job on the approval page", () => {
  const stored = (tier: string) =>
    jobPayload(
      [
        { payload: { method: "POST", path: "/api/assr", body: { complaint_issue: "ZZTEST" }, tier: "normal", module: "service-cases", fingerprint: null, beforePath: null }, summary: "Open the service case" },
        { payload: { method: "PATCH", path: "/api/assr/41", body: { remark: "ZZTEST" }, tier, module: "service-cases", fingerprint: { remark: JSON.stringify("old") }, beforePath: "/api/assr/41" }, summary: "Change the remark" },
        { payload: { method: "PUT", path: "/api/hr/punch-settings", body: { grace: 5 }, tier: "normal", module: "hr", fingerprint: { grace: JSON.stringify(3) }, beforePath: "/api/hr/punch-settings" }, summary: "Change the grace minutes" },
      ],
      "Complaint from ZZTEST",
      "HOUZS",
    );

  /* A settings-style route matches the catalogue with no :param at all. Dropping its name to give a create step
     no id blanked the Record column of the Excel download for every existing bulk change on those routes, so the
     name is dropped only for a step that OPENS the record (owner 2026-12-24). */
  it("keeps the record name for a route that matches with no id of its own", () => {
    const rowsOnly = { bulk: true, rows: [{ method: "PUT", path: "/api/hr/punch-settings", body: { grace: 5 }, fingerprint: { grace: "3" } }] };
    expect(bulkPairs(rowsOnly).map((p) => p.field)).toEqual(["Row 1 punch-settings: grace"]);
  });

  it("leaves a creating step without an id instead of showing the path as one", () => {
    const pairs = bulkPairs(stored("normal"));
    expect(pairs.some((p) => p.field.startsWith("Step 1: "))).toBe(true);
    expect(pairs.some((p) => p.field.includes("Step 1 assr"))).toBe(false);
    expect(pairs.some((p) => p.field.startsWith("Step 2 41: "))).toBe(true);
  });

  it("numbers the before -> after pairs as steps, not rows", () => {
    const pairs = bulkPairs(stored("normal"));
    expect(pairs.length).toBeGreaterThan(0);
    for (const p of pairs) expect(p.field).toMatch(/^Step [123][: ]/);
    expect(pairs.some((p) => p.field.startsWith("Row "))).toBe(false);
  });

  it("marks the row as a job and carries the partial-failure lines onto the card", () => {
    const payload = stored("high");
    const v = approvalView(
      { id: "mcpx_1", kind: "route", payload_json: JSON.stringify(payload), summary: "s", created_at: "2026-12-24T00:00:00.000Z", expires_at: "2099-01-01T00:00:00.000Z", used_at: null, outcome: "awaiting_approval" },
      Date.parse("2026-12-24T00:05:00.000Z"),
    );
    expect(v).not.toBeNull();
    expect(v!.bulk?.job).toBe(true);
    expect(v!.bulk?.total).toBe(3);
    for (const l of JOB_PARTIAL_LINES) expect(v!.lines).toContain(l);
    const marks = v!.lines.join("\n");
    expect(marks).toMatch(/Step 1 can NEVER be put back through the AI: it opens a record or sends something out/);
    expect(marks).toMatch(/Step 2 can NEVER be put back through the AI: it changes lines, or the ERP reviews it/);
    expect(marks).not.toMatch(/Step 3 can NEVER/);
  });
});

describe("running a job", () => {
  const jobRow = (tier: string): PendingAction =>
    ({
      id: "mcpx_1",
      kind: "route",
      tokenId: "t",
      summary: "Complaint from ZZTEST",
      payload: jobPayload(
        [
          { payload: { method: "POST", path: "/api/assr", body: {}, tier: "normal" }, summary: "Open the service case" },
          { payload: { method: "PATCH", path: "/api/assr/41", body: {}, tier }, summary: "Change the remark" },
        ],
        "Complaint from ZZTEST",
        null,
      ),
    }) as unknown as PendingAction;

  const confirmOne = async (_d: RouteWriteDeps, row: PendingAction): Promise<RouteOut> =>
    String((row.payload as Record<string, unknown>).path).endsWith("/41")
      ? { text: "Not done: the ERP says you may not do this.", isError: true, status: 403, note: "no", target: "t" }
      : { text: "Done: the ERP saved the change under your name.", isError: false, status: 201, note: "", target: "t" };

  it("a job refuses to run outside the ERP approval, and says job, not bulk change", async () => {
    const finished: string[] = [];
    const out = await runBulkChange(fakeDeps([], finished), jobRow("high"), "c", false, confirmOne);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/this job runs only from your Approve click/);
    expect(finished[0]).toMatch(/failed/);
  });

  it("leaves the step that ran done when a later step fails, and reports both", async () => {
    const run = memoryRun();
    const finished: string[] = [];
    const out = await runBulkChange(fakeDeps([], finished, run), jobRow("normal"), "c", true, confirmOne);
    expect(run.saved.get(1)).toMatchObject({ ok: true });
    expect(run.saved.get(2)).toMatchObject({ ok: false });
    expect(out.text).toMatch(/1 of 2 steps went through/);
    expect(out.text).toMatch(/Done and NOT rolled back: step 1/);
    expect(out.text).toMatch(/step 2 .*you may not do this/);
    expect(out.text).not.toMatch(/all-or-nothing/i);
    expect(out.text).not.toMatch(/all-or-nothing|job failed/i);
    expect(finished[0]).toMatch(/1 of 2 steps changed/);
  });

  /* The whole premise is that a later step hangs off what an earlier one did, so running on after a failure
     would act on a record that is not there: a reply sent about a service case that was never opened. A bulk
     change's rows are independent and must keep going (owner 2026-12-24). */
  it("stops a job at the step that did not go through, and does not touch the steps after it", async () => {
    const run = memoryRun();
    const row = { ...jobRow("normal") } as PendingAction;
    const rows = (row.payload as Record<string, unknown>).rows as Record<string, unknown>[];
    (row.payload as Record<string, unknown>).rows = [
      { method: "PATCH", path: "/api/assr/41", body: {}, tier: "normal", rowSummary: "Move the delivery date" },
      ...rows.filter((r) => String(r.path) !== "/api/assr/41"),
      { method: "PATCH", path: "/api/assr/99", body: {}, tier: "normal", rowSummary: "Reply to the customer" },
    ];
    const out = await runBulkChange(fakeDeps([], [], run), row, "c", true, confirmOne);
    expect(run.saved.get(1)).toMatchObject({ ok: false });
    expect(run.saved.has(2)).toBe(false);
    expect(run.saved.has(3)).toBe(false);
    expect(out.text).toMatch(/Not attempted: steps 2, 3/);
  });

  it("keeps running a bulk change after a failed row, because its rows stand alone", async () => {
    const run = memoryRun();
    const bulk = { ...jobRow("normal") } as PendingAction;
    const p = { ...(bulk.payload as Record<string, unknown>) };
    delete p.job;
    p.rows = [
      { method: "PATCH", path: "/api/assr/41", body: {}, tier: "normal", rowSummary: "a" },
      { method: "PATCH", path: "/api/assr/42", body: {}, tier: "normal", rowSummary: "b" },
    ];
    await runBulkChange(fakeDeps([], [], run), { ...bulk, payload: p } as PendingAction, "c", true, confirmOne);
    expect(run.saved.get(1)).toMatchObject({ ok: false });
    expect(run.saved.get(2)).toMatchObject({ ok: true });
  });
});

describe("the tool's description agrees with the handler", () => {
  const tool = () => ROUTE_TOOLS.find((t) => t.name === "propose_job")!;

  it("is registered, and says always high-risk, which is what jobTierOf does", () => {
    expect(tool()).toBeTruthy();
    expect(jobTierOf(["normal", "normal"]).tier).toBe("high");
    expect(tool().description).toMatch(/ALWAYS high-risk/);
    expect(tool().description).not.toMatch(/HIGHEST of its steps, and \d+ steps or more/);
  });

  it("tells the AI the steps are not all-or-nothing, which is what runBulkChange does", () => {
    expect(tool().description).toMatch(/NOT ALL-OR-NOTHING/);
    expect(tool().description).toMatch(/steps before it stay done/);
    expect(tool().description).toMatch(/the job STOPS there, and the steps after it are not attempted/);
    expect(tool().description).not.toMatch(/rolled back together|all or nothing will|undone together/i);
  });

  it("warns the model that a step which opens or sends can never be put back, which is what undoPlanFor does", () => {
    expect(tool().description).toMatch(/OPENS a record, SENDS something out, changes lines or is reviewed by the ERP can NEVER be put back/);
    expect(tool().description).toMatch(/the card marks each of those with its reason/);
    expect(tool().description).not.toMatch(/each can be undone on its own/);
    expect(cannotBeUndone({ method: "POST", path: "/api/assr", beforePath: "" })).toBe(true);
  });

  it("promises a step may open a new record, and names the two and eight step bounds it enforces", () => {
    expect(tool().description).toMatch(/a step may open a new record/);
    expect(tool().description).toMatch(new RegExp(`2 to ${JOB_MAX} steps`));
  });
});
