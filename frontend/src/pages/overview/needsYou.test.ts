import { describe, expect, it } from "vitest";
import { needsYou, type HomeItem, type HomeList } from "./needsYou";

const item = (type: string, id: number, severity: HomeItem["severity"] = "info"): HomeItem => ({ type, id, title: `${type} ${id}`, subtitle: "", severity, link: `/${type}/${id}` });
const list = (o: Partial<HomeList>): HomeList => ({ my_tasks: [], review_queue: [], blockers: [], this_week: [], ...o });

describe("needsYou", () => {
  it("shows a case once, under the reason that presses most", () => {
    const rows = needsYou(list({
      my_tasks: [item("assr", 9, "error")],
      review_queue: [item("assr_review", 9, "warning")],
      blockers: [item("assr_stuck", 9, "warning"), item("assr_breach", 9, "error")],
    }));
    expect(rows.map((r) => [r.id, r.why])).toEqual([[9, "late"]]);
  });

  it("puts late work first and what is only coming up last", () => {
    const rows = needsYou(list({
      this_week: [item("project_upcoming", 1)],
      my_tasks: [item("project_task", 2)],
      blockers: [item("assr_stuck", 3, "warning"), item("project_defect", 4, "warning"), item("assr_breach", 5, "error")],
      review_queue: [item("project_review", 6, "warning")],
    }));
    expect(rows.map((r) => r.why)).toEqual(["late", "approve", "fix", "standing", "todo", "soon"]);
  });

  it("keeps two different records that carry the same number", () => {
    expect(needsYou(list({ my_tasks: [item("assr", 7), item("project_task", 7)] }))).toHaveLength(2);
  });
});
