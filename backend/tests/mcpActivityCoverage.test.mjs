import { describe, expect, it } from "vitest";
import { activitySql, coverage, totals } from "../scripts/lib/mcp-activity-coverage.mjs";

const routes = [
  { method: "PATCH", path: "/api/scm/orders/:id", tier: "high", module: "sales" },
  { method: "POST", path: "/api/files", tier: "never", module: "files", reason: "file upload" },
  { method: "PATCH", path: "/api/rooms/:id", tier: "high", module: "meetings" },
  { method: "POST", path: "/api/a/:x/:act{on|off}", tier: "normal", module: "a" },
  { method: "POST", path: "/api/pull", tier: "high", module: "hr" },
];
const gaps = { "PATCH /api/rooms/:id": "REFUSED at the door", "POST /api/pull": "opened and proposable: reads nothing first" };
const row = (method, route, done = 1) => ({ method, route, done, refused: 0 });

describe("activity against the write catalogue (owner 2026-12-25)", () => {
  it("each action is open, blocked, closed with its reason, or missing", () => {
    const list = coverage([row("PATCH", "/api/scm/orders/:docNo", 7), row("POST", "/api/files/"), row("PATCH", "/api/rooms/:id"), row("POST", "/api/a/:id/:act{on|off}"), row("POST", "/api/pull"), row("POST", "/api/new"), row("DELETE", "/api/scm/orders/:id")], routes, gaps, {});
    expect(list.map((r) => r.status)).toEqual(["open", "closed", "blocked", "open", "open", "missing", "missing"]);
    expect(list[1].reason).toBe("file upload");
    expect(totals(list).open).toEqual({ actions: 3, done: 9 });
  });

  it("a closed route that a named tool does counts as open, and says which tool", () => {
    expect(coverage([row("POST", "/api/files")], routes, gaps, { "POST /api/files": "propose_attachment" })[0]).toMatchObject({ status: "open", reason: "through propose_attachment" });
  });

  it("two catalogue routes of the same shape are not guessed between", () => {
    const twins = [{ method: "PUT", path: "/api/t/:a", tier: "high" }, { method: "PUT", path: "/api/t/:b", tier: "never" }];
    expect(coverage([row("PUT", "/api/t/:c")], twins, {}, {})[0].status).toBe("missing");
  });

  it("counts by sample weight, writes only", () => {
    expect(activitySql(90)).toContain("SUM(IF(blob3 < '300', _sample_interval, 0))");
    expect(activitySql(90)).not.toContain("GET");
  });
});
