import { describe, expect, it } from "vitest";
import { bulkOutcome, jobOutcome, jobTwinLines, runBulkChange } from "./mcp-bulk";
import { actionOutcome } from "./mcp-actions";
import { bulkProgress, type BulkRowResult } from "./mcp-bulk-store";
import { OUTCOME_UNKNOWN, readRefusalText, repeatedAnswer } from "./mcp-outcome";
import { writeOutcome } from "./mcp-write-actions";
import { routeOutcomeText, type RouteWriteDeps } from "./mcp-route-writes";
import type { PendingAction } from "./mcp-store";

const DONE = "Done: the ERP saved the change under your name. It shows in the record's history.";
const row = (n: number, text: string, ok = true): BulkRowResult => ({ row: n, record: `ZZTEST-${n}`, ok, status: ok ? 200 : 409, text, state: "ran", at: "" });

describe("a saved change that missed a part is never called done", () => {
  it.each([
    ["price not copied to a delivery order", { ok: true, doCopyFailed: ["ZZTEST-DO-1"] }, "not copied to delivery order ZZTEST-DO-1"],
    ["price not copied to an invoice", { ok: true, siCopyFailed: ["ZZTEST-SI-1"] }, "not copied to invoice ZZTEST-SI-1"],
    ["lorry run not set", { ok: true, trip: null, tripWiring: { failed: true, reason: "lorry is full" } }, "the lorry run may not be right (lorry is full): check it on the Delivery Planning board"],
    ["some fields had no delivery order", { ok: true, written: { so: true, do: false }, no_do_hint: "No delivery order exists yet." }, "No delivery order exists yet"],
    ["credit note without its knock-off", { ok: true, knockOffFailed: "CN-1 is saved, but its knock-off is not" }, "its knock-off is not"],
    ["item codes not created", { model: {}, autoCreateFailed: ["ZZ-1"] }, "item codes were not created: ZZ-1"],
    ["some stops not moved", { ok: false, moved: 2, failed: 1, crewSyncError: null }, "1 of 3 stop changes did not save, and the stop you moved may be one of them"],
    ["crew not copied after a lorry run edit", { trip: {}, crewSyncError: "zz" }, "the crew was not copied to the delivery orders (zz)"],
    ["a receipt saved but not posted", { created: [{ grnNumber: "ZZTEST-GRN-1", posted: false, postError: "zz" }], total: 1 }, "ZZTEST-GRN-1 is saved but NOT posted (zz)"],
    ["a receipt whose stock did not go in", { created: [{ posted: true, movementErrors: ["zz lot"] }], total: 1 }, "the stock did not move as it should (zz lot)"],
    ["a return whose racks were missed", { ok: true, rackErrors: ["zz rack"] }, "the racks were not updated (zz rack)"],
    ["a PO not recounted", { grn: {}, recountError: "zz" }, "the received quantity on the PO was not recounted (zz)"],
    ["a document AutoCount did not get", { id: "1", acNotSent: [{ code: "ac_not_sent", message: "Saved. This order has NOT reached the accounts." }] }, "This order has NOT reached the accounts"],
    ["a PO that could not be saved beside one that was", { created: [{ id: "1" }], total: 1, dropped: [{ supplierId: "zz", lineCount: 2 }] }, "1 of the new documents could not be saved"],
    ["some rows of an import", { upserted: 3, failed: 2 }, "2 did not go through"],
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

  it("a create that made nothing is not done, and one that made and posted something is", () => {
    expect(routeOutcomeText(201, { created: [], total: 0 })).toEqual({ ok: false, text: "Not done: the ERP answered without an error but created nothing." });
    expect(routeOutcomeText(201, { created: [{ grnNumber: "ZZTEST-GRN-1", posted: true }], total: 1 })).toEqual({ ok: true, text: DONE });
    expect(routeOutcomeText(200, { ok: true, created: [], updated: 3 })).toEqual({ ok: true, text: DONE });
  });

  it("a warning is passed on, and the change is still done", () => {
    expect(routeOutcomeText(200, { warnings: ["ZZTEST-PO-1 needs a new date"] })).toEqual({ ok: true, text: `${DONE} Please check: ZZTEST-PO-1 needs a new date` });
    expect(routeOutcomeText(200, { moved: 4, skipped: ["zz"] }).text).toBe(`${DONE} Please check: the ERP left out 1`);
    expect(routeOutcomeText(200, { changed: 4, skipped: 0 }).text).toBe(DONE);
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

describe("a server error after sending is not known, never Not done", () => {
  const erred = { error: "zz" };
  it.each([500, 502, 503, 504])("HTTP %s on every write path", (status) => {
    for (const out of [routeOutcomeText(status, erred), actionOutcome("email", status, erred), writeOutcome("note", status, erred)]) expect(out).toEqual({ ok: false, text: OUTCOME_UNKNOWN });
  });

  it("501 is a feature that is not set up, so it never wrote", () => {
    expect(routeOutcomeText(501, { error: "not_set_up" }).text).toMatch(/^Not done: not set up\./);
  });

  it("an order that saved but kept its lock is saved, with what may be missing", () => {
    const out = routeOutcomeText(500, { error: "so_edit_lease_release_failed", message: "zz" });
    expect(out).toMatchObject({ ok: true, partial: true });
    expect(out.text).toMatch(/^Partly done: the ERP saved the change .*AutoCount and the delivery orders may not have the change/);
  });

  it("a bulk row with no known result is left for the person to check, not listed as refused", () => {
    const rows = [row(1, DONE), row(2, OUTCOME_UNKNOWN, false)];
    expect(bulkProgress(2, rows)).toEqual({ done: [1], failed: [], uncertain: [2], notRun: [] });
    expect(bulkOutcome(2, rows).text).toContain("Not known whether these were saved, check each in the ERP: row 2 ZZTEST-2");
    expect(jobOutcome(2, rows).text).toContain("may or may not have gone through: step 2");
  });
});

describe("a repeated confirm is told the first answer", () => {
  const at = "2026-12-25T02:00:00.000Z";
  const say = (outcome: string, note: string, usedAt = at) => repeatedAnswer({ outcome, note, usedAt, expiresAt: at }, () => "25/12/2026 10:00");
  it.each([
    ["done", "HTTP 201", false, /^Already done at 25\/12\/2026 10:00 .*Do not propose it again\.$/],
    ["done", "Partly done: the lorry run was not set.", false, /Partly done: the lorry run was not set\. Do not propose it again/],
    ["failed", "HTTP 500", true, /^Already sent once.*It is not known whether this was saved/],
    ["done", "2 of 2 rows changed", false, /^Already done/],
    ["done", "1 of 2 rows changed", false, /^Already run once.*1 of 2 rows changed\. .*each row.*propose only what is still missing/],
    ["failed", "0 of 2 rows changed, 2 not known", true, /^Already run once.*2 not known.*check any that are not known/],
    ["done", "Done: saved. Please check: ZZTEST", false, /^Already done.*Please check: ZZTEST/],
    ["failed", "stale record", true, /it was not done \(stale record\)/],
    ["cancelled", "", true, /^Already cancelled/],
    ["rejected", "", true, /^Already rejected/],
    ["confirmed", "", true, /no result is saved yet.*do not propose it again until you have/],
    ["approved", "", true, /no result is saved yet/],
  ] as const)("%s (%s)", (outcome, note, isError, says) => {
    const o = say(outcome, note);
    expect(o.isError).toBe(isError);
    expect(o.text).toMatch(says);
  });
  it("only one that expired unused is offered again", () => {
    expect(say("", "", "").text).toMatch(/^This confirmation expired .*Propose it again if the person still wants it/);
  });
});

it("a job's approval page keeps a step's same-record warning", () => {
  expect(jobTwinLines([{ path: "/a" }, { path: "/b", twin: "Warning: zz" }])).toEqual(["Step 2: Warning: zz"]);
});

describe("a refused read says why", () => {
  it("passes on the sentence the ERP wrote, not its code", () => {
    expect(readRefusalText(400, { error: "unknown_status", message: '"OUTSTANDING" is not a status on this list.' })).toBe('"OUTSTANDING" is not a status on this list.');
  });

  it("puts a code without a sentence into words", () => {
    expect(readRefusalText(404, { error: "sales_order_not_found" })).toBe("sales order not found");
    expect(readRefusalText(400, { error: "Pick a date first.", message: " " })).toBe("Pick a date first.");
  });

  it("says the number when the ERP gave nothing else", () => {
    expect(readRefusalText(404, null)).toBe("HTTP 404");
    expect(readRefusalText(400, "no")).toBe("HTTP 400");
  });
});
