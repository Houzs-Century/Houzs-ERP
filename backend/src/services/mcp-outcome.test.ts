import { describe, expect, it } from "vitest";
import { bulkOutcome, jobOutcome, runBulkChange } from "./mcp-bulk";
import type { BulkRowResult } from "./mcp-bulk-store";
import { routeOutcomeText, type RouteWriteDeps } from "./mcp-route-writes";
import type { PendingAction } from "./mcp-store";

const DONE = "Done: the ERP saved the change under your name. It shows in the record's history.";
const row = (n: number, text: string, ok = true): BulkRowResult => ({ row: n, record: `ZZTEST-${n}`, ok, status: ok ? 200 : 409, text, state: "ran", at: "" });

describe("a saved change that missed a part is never called done", () => {
  it.each([
    ["price not copied to a delivery order", { ok: true, doCopyFailed: ["ZZTEST-DO-1"] }, "not copied to delivery order ZZTEST-DO-1"],
    ["price not copied to an invoice", { ok: true, siCopyFailed: ["ZZTEST-SI-1"] }, "not copied to invoice ZZTEST-SI-1"],
    ["lorry run not set", { ok: true, trip: null, tripWiring: { failed: true, reason: "lorry is full" } }, "the lorry run was not set (lorry is full)"],
    ["some fields had no delivery order", { ok: true, written: { so: true, do: false }, no_do_hint: "No delivery order exists yet." }, "No delivery order exists yet"],
    ["credit note without its knock-off", { ok: true, knockOffFailed: "CN-1 is saved, but its knock-off is not" }, "its knock-off is not"],
    ["item codes not created", { model: {}, autoCreateFailed: ["ZZ-1"] }, "item codes were not created: ZZ-1"],
    ["some stops not moved", { ok: false, moved: 2, failed: 1, crewSyncError: null }, "1 of 3 stop changes did not save, and the stop you moved may be one of them"],
    ["crew not copied after a lorry run edit", { trip: {}, crewSyncError: "zz" }, "the crew was not copied to the delivery orders (zz)"],
    ["crew not copied", { ok: false, moved: 2, failed: 0, crewSyncError: "zz" }, "the crew was not copied to the delivery orders (zz)"],
  ])("%s", (_name, body, says) => {
    const out = routeOutcomeText(200, body);
    expect(out).toMatchObject({ ok: true, partial: true });
    expect(out.text).toMatch(/^Partly done: /);
    expect(out.text).toContain(says);
  });

  it("the same keys on a clean save are not a miss", () => {
    for (const body of [{ ok: true, doCopyFailed: [], siCopyFailed: [] }, { ok: true, no_do_hint: null, written: { so: true, do: true } }, { ok: true, trip: null }, { model: {}, autoCreateFailed: [] }, { ok: true, moved: 2, failed: 0, crewSyncError: null }, { warnings: [] }]) {
      expect(routeOutcomeText(200, body)).toEqual({ ok: true, text: DONE });
    }
  });

  it("a save that wrote no part answers Not done, with the ERP's own reason", () => {
    expect(routeOutcomeText(200, { ok: true, written: { so: false, do: false }, no_do_hint: "Create a DO first." })).toEqual({ ok: false, text: "Not done: Create a DO first." });
    expect(routeOutcomeText(200, { ok: false, moved: 0, failed: 2, crewSyncError: null }).ok).toBe(false);
  });

  it("a warning is passed on, and the change is still done", () => {
    expect(routeOutcomeText(200, { warnings: ["ZZTEST-PO-1 needs a new date"] })).toEqual({ ok: true, text: `${DONE} Please check: ZZTEST-PO-1 needs a new date` });
  });
});

describe("a bulk change and a job count a half-finished row as half finished", () => {
  const part = "Partly done: the ERP saved the change under your name, but it was not copied to invoice ZZTEST-SI-1.";
  it("bulk", () => {
    const out = bulkOutcome(2, [row(1, DONE), row(2, part)]);
    expect(out).toMatchObject({ done: 2, status: 207 });
    expect(out.text).toContain("Partly done: 2 of 2 rows changed, 1 of them only in part.");
    expect(out.text).toContain("Only in part: row 2 ZZTEST-2 (the ERP saved");
    expect(bulkOutcome(2, [row(1, DONE), row(2, DONE)])).toMatchObject({ status: 200 });
  });
  it("job", () => {
    const out = jobOutcome(2, [row(1, part)]);
    expect(out).toMatchObject({ done: 1, status: 207 });
    expect(out.text).toContain("Only partly done: step 1");
    expect(out.text).toContain("Not attempted: step 2.");
    expect(jobOutcome(1, [row(1, part)]).text).not.toContain("all 1 steps went through");
  });
  it("a warning on one row reaches the person in a bulk change and in a job", () => {
    const warned = `${DONE} Please check: ZZTEST-PO-1 needs a new date`;
    expect(bulkOutcome(1, [row(1, warned)]).text).toContain("Please check: row 1 ZZTEST-1 (ZZTEST-PO-1 needs a new date)");
    expect(jobOutcome(1, [row(1, warned)]).text).toContain("Please check: step 1 ZZTEST-1 (ZZTEST-PO-1 needs a new date)");
  });
  it("a job that did not finish cleanly starts with Partly done, which the approval page shows as a problem", () => {
    expect(jobOutcome(3, [row(1, DONE), row(2, "Not done: zz", false)]).text).toMatch(/^Partly done: 1 of 3 steps/);
    expect(jobOutcome(2, [row(1, DONE), row(2, part)]).text).toMatch(/^Partly done: 2 of 2 steps went through, 1 of them only in part/);
  });
  it("a job stops after a step that went through only in part; a bulk change runs its other rows", async () => {
    for (const [job, ran, note] of [[true, 1, "done 1 of 2 steps changed, 1 of them only in part"], [false, 2, "done 2 of 2 rows changed, 1 of them only in part"]] as const) {
      const saved: BulkRowResult[] = [];
      const finished: string[] = [];
      const deps = {
        now: () => 0,
        finish: async (_id: string, outcome: string, why: string) => void finished.push(`${outcome} ${why}`),
        bulk: { sliceMs: 60_000, rows: async () => saved, open: async () => true, start: async () => true, save: async (_id: string, r: BulkRowResult) => void saved.push(r) },
      } as unknown as RouteWriteDeps;
      const rows = [1, 2].map((n) => ({ method: "PATCH", path: `/api/x/${n}`, body: {} }));
      const one = async (_d: unknown, r: PendingAction) => (r.id.endsWith(".r1") ? { text: part, isError: false, partial: true, status: 200, note: "", target: "t" } : { text: DONE, isError: false, status: 200, note: "", target: "t" });
      await runBulkChange(deps, { id: "mcpx_1", kind: "route", payload: { bulk: true, ...(job ? { job: true } : {}), rows }, summary: "s" } as unknown as PendingAction, "c", true, one);
      expect(saved).toHaveLength(ran);
      expect(saved[0]).toMatchObject({ ok: true, text: part });
      expect(finished).toEqual([note]);
    }
  });
});
