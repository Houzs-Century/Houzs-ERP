import { describe, expect, it } from "vitest";
import { matchRoute, WRITE_CATALOG } from "./mcp-route-catalog";
import { currentPath, currentRecord, identityKeys } from "./mcp-current-value";
import { catalogModules } from "./mcp-switch-plan";

const routeOf = (method: string, path: string) => {
  const hit = matchRoute(method, path);
  if (!hit?.route.current) throw new Error(`${method} ${path} has no current reader`);
  return { route: hit.route, current: hit.route.current };
};

describe("an edit with no record id in its path is shown before -> after (Hookka #1833, #1838, #1839)", () => {
  it("attendance: the page of that day, and the row of that employee", () => {
    const { route, current } = routeOf("PUT", "/api/hr/attendance");
    const body = { employeeId: 7, date: "2026-12-22", status: "PRESENT" };
    expect(currentPath(route, body)).toBe("/api/hr/attendance?date=2026-12-22");
    expect(identityKeys(current)).toEqual(expect.arrayContaining(["employeeId", "date"]));
    const page = { rows: [{ employee: { id: 6 }, day: { status: "LEAVE" } }, { employee: { id: 7 }, day: { status: "ABSENT" } }] };
    expect(currentRecord(current, body, page)).toMatchObject({ employeeId: 7, date: "2026-12-22", status: "ABSENT" });
  });

  it("no such row yet reads as empty, never as another person's values", () => {
    const { current } = routeOf("PUT", "/api/hr/attendance");
    expect(currentRecord(current, { employeeId: 9, date: "2026-12-22", status: "PRESENT" }, { rows: [{ employee: { id: 6 }, day: { status: "LEAVE" } }] }).status ?? null).toBeNull();
  });

  it("without the keys that name the row there is nothing to read", () => {
    expect(currentPath(routeOf("PUT", "/api/hr/attendance").route, { date: "2026-12-22" })).toBeNull();
  });

  it("every reader is a page address, and none sits on a route the AI may never call", () => {
    const with_ = WRITE_CATALOG.filter((r) => r.current);
    expect(with_.length).toBeGreaterThan(10);
    for (const r of with_) {
      expect(r.current?.read.startsWith("/api/"), r.path).toBe(true);
      expect(r.tier, r.path).not.toBe("never");
    }
  });
});

describe("the High-risk switch (Hookka #1812)", () => {
  it("is offered wherever a change can turn high-risk, not only where a route always is", () => {
    for (const m of catalogModules()) if (m.high > 0) expect(m.canHigh, m.module).toBe(true);
  });
});
