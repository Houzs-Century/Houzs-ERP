import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApprovalBody, partWord, rowProblems, summaryLines, type ApprovalItem } from "./AiConnectorApprovals";

afterEach(cleanup);

/*
 * Fixture text, NOT a copy of the card's wording: what the page must prove is that it renders whatever lines the
 * server sends, unmangled. The words themselves are the backend's, and `JOB_PARTIAL_LINES` is held true against
 * the handler in backend/src/services/mcp-job.test.ts; a copy here would only rot (owner 2026-12-24).
 */
const JOB_LINES = ["ZZTEST line one, sent by the server.", "ZZTEST line two, with a (bracket) and a 7-day mention."];

const item = (over: Partial<ApprovalItem> = {}): ApprovalItem =>
  ({
    id: "mcpx_1",
    state: "waiting",
    title: "Complaint from ZZTEST Tan",
    module: "service-cases",
    tier: "high",
    company: "HOUZS",
    pairs: [
      { field: "Step 1 assr: complaint_issue", before: "(new record)", after: "Door scratched" },
      { field: "Step 2 41: remark", before: "", after: "ZZTEST" },
    ],
    lines: JOB_LINES,
    createdAt: "2026-12-24T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    decidedAt: "",
    result: "",
    bulk: { total: 3, done: 0, failed: 0, uncertain: 0, left: 3, job: true, rows: [] },
    ...over,
  }) as ApprovalItem;

describe("a job card on the approval page", () => {
  it("counts its parts as steps, not rows", () => {
    expect(partWord(item())).toBe("step");
    expect(summaryLines(item())).toEqual(["3 steps"]);
    expect(summaryLines(item({ bulk: { total: 3, done: 0, failed: 0, uncertain: 0, left: 3, rows: [] } }))).toEqual(["3 rows"]);
  });

  it("a closed card names what will change: no old value for a new record, and at most five fields one by one", () => {
    const pair = (field: string, before: string, after: string) => ({ field, before, after });
    expect(summaryLines(item({ bulk: undefined, pairs: [pair("reason", "(new record)", "Family"), pair("phone", "0123", "0129")] }))).toEqual(["Reason: Family", "Phone: 0123 \u2192 0129"]);
    expect(summaryLines(item({ bulk: undefined, pairs: [1, 2, 3, 4, 5, 6].map((n) => pair("reason", "(new record)", String(n))) })).at(-1)).toBe("and 1 more: open to see it");
  });

  it("after a run, says which steps went through and which were not attempted", () => {
    const [line] = summaryLines(item({ state: "done", bulk: { total: 4, done: 2, failed: 1, uncertain: 0, left: 1, job: true, rows: [] } }));
    expect(line).toMatch(/2 of 4 steps done/);
    expect(line).toMatch(/1 not attempted/);
  });

  it("names a failed step as a step", () => {
    const problems = rowProblems(item({ bulk: { total: 2, done: 1, failed: 1, uncertain: 0, left: 0, job: true, rows: [{ row: 2, ok: false, text: "Not done: the ERP says you may not do this." }] } }));
    expect(problems).toEqual(["Step 2: Not done: the ERP says you may not do this."]);
  });

  it("lists a step that went through only in part, not a clean one", () => {
    const rows = [{ row: 1, ok: true, text: "Done: saved." }, { row: 2, ok: true, text: "Partly done: it was not copied to invoice ZZTEST-SI-1." }, { row: 3, ok: true, text: "Done: saved. Please check: ZZTEST" }];
    expect(rowProblems(item({ bulk: { total: 2, done: 2, failed: 0, uncertain: 0, left: 0, job: true, rows } }))).toEqual(["Step 2: Partly done: it was not copied to invoice ZZTEST-SI-1.", "Step 3: Done: saved. Please check: ZZTEST"]);
  });

  it("shows the one-piece-of-work badge and the partial-failure lines in the DOM", () => {
    const { container } = render(<ApprovalBody it={item()} />);
    expect(screen.getByText("One piece of work, 3 steps")).toBeTruthy();
    const notes = [...container.querySelectorAll("pre")].map((n) => n.textContent).join("\n");
    for (const l of JOB_LINES) expect(notes).toContain(l);
  });

  it("a plain bulk change shows no such badge", () => {
    render(<ApprovalBody it={item({ lines: [], bulk: { total: 3, done: 0, failed: 0, uncertain: 0, left: 3, rows: [] } })} />);
    expect(screen.queryByText(/One piece of work/)).toBeNull();
  });
});

import { bulkSheetRows } from "./aiApprovalExcel";
import { rowsSoFar } from "./useAiApprovalRun";

describe("the Excel a person downloads, and the progress bar", () => {
  it("reads a job's steps, including the step that opens a record and has no id", () => {
    const rows = bulkSheetRows({
      pairs: [
        { field: "Step 1: complaint_issue", before: "(new record)", after: "Door scratched" },
        { field: "Step 2 ZZ-SO-1: customerDeliveryDate", before: "2026-12-28", after: "2027-01-09" },
      ],
      bulk: { total: 2, done: 1, failed: 1, uncertain: 0, left: 0, job: true, rows: [{ row: 1, ok: true, text: "Done" }, { row: 2, ok: false, text: "Not done: the ERP says you may not do this." }] },
    } as ApprovalItem);
    expect(rows[0][0]).toBe("Step");
    expect(rows[1][0]).toBe(1);
    expect(rows[1].at(-1)).toBe("Done");
    expect(rows[2][0]).toBe(2);
    expect(rows[2][1]).toBe("ZZ-SO-1");
    expect(rows[2].at(-1)).toMatch(/you may not do this/);
    expect(rows.some((r) => r.at(-1) === "Not run")).toBe(false);
  });

  it("still reads a bulk row whose route has no id in its path", () => {
    const rows = bulkSheetRows({
      pairs: [{ field: "Row 1: note", before: "old", after: "new" }],
      bulk: { total: 1, done: 1, failed: 0, uncertain: 0, left: 0, rows: [{ row: 1, ok: true, text: "Done" }] },
    } as ApprovalItem);
    expect(rows[0][0]).toBe("Row");
    expect(rows[1][0]).toBe(1);
    expect(rows[1].at(-1)).toBe("Done");
  });

  it("the progress bar reads a job's steps as well as a bulk change's rows", () => {
    expect(rowsSoFar("120 of 500 rows have run so far.")).toEqual({ done: 120, total: 500 });
    expect(rowsSoFar("1 of 3 steps have run so far.")).toEqual({ done: 1, total: 3 });
  });
});
