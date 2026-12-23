import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApprovalBody, partWord, rowProblems, summaryLine, type ApprovalItem } from "./AiConnectorApprovals";

afterEach(cleanup);

const JOB_LINES = [
  "These steps are NOT all-or-nothing. They run one after another, each as its own change under your name.",
  "If one step does not go through, the steps before it STAY DONE: each is logged on its own and each can be undone on its own for 7 days. The step that failed tells you the ERP's own reason, and nothing is quietly rolled back.",
];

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
    expect(summaryLine(item())).toBe("3 steps");
    expect(summaryLine(item({ bulk: { total: 3, done: 0, failed: 0, uncertain: 0, left: 3, rows: [] } }))).toBe("3 rows");
  });

  it("after a run, says which steps went through and which were not attempted", () => {
    const line = summaryLine(item({ state: "done", bulk: { total: 4, done: 2, failed: 1, uncertain: 0, left: 1, job: true, rows: [] } }));
    expect(line).toMatch(/2 of 4 steps done/);
    expect(line).toMatch(/1 not attempted/);
  });

  it("names a failed step as a step", () => {
    const problems = rowProblems(item({ bulk: { total: 2, done: 1, failed: 1, uncertain: 0, left: 0, job: true, rows: [{ row: 2, ok: false, text: "Not done: the ERP says you may not do this." }] } }));
    expect(problems).toEqual(["Step 2: Not done: the ERP says you may not do this."]);
  });

  it("shows the one-piece-of-work badge and the partial-failure lines in the DOM", () => {
    const { container } = render(<ApprovalBody it={item()} />);
    expect(screen.getByText("One piece of work, 3 steps")).toBeTruthy();
    const notes = [...container.querySelectorAll("pre")].map((n) => n.textContent).join("\n");
    for (const l of JOB_LINES) expect(notes).toContain(l);
    expect(notes).toMatch(/NOT all-or-nothing/);
    expect(notes).toMatch(/STAY DONE/);
    expect(notes).not.toMatch(/undone together|rolled back together/i);
  });

  it("a plain bulk change shows no such badge", () => {
    render(<ApprovalBody it={item({ lines: [], bulk: { total: 3, done: 0, failed: 0, uncertain: 0, left: 3, rows: [] } })} />);
    expect(screen.queryByText(/One piece of work/)).toBeNull();
  });
});
