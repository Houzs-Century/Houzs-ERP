import { afterEach, describe, expect, test, vi } from "vitest";
import { phoneScreenName } from "./pageSpeedApp";
import { staffPagePattern, toPatternRows } from "./pageSpeedPages";
import { correlatedFetch, onRequestStarted } from "./requestCorrelation";

afterEach(() => vi.unstubAllGlobals());

describe("staffPagePattern", () => {
  test("ids and document numbers leave the path", () => {
    expect(staffPagePattern("/scm/purchase-orders/01a88527-47b3-468c-95d0-c291d895340b")).toBe("/scm/purchase-orders/:id");
    expect(staffPagePattern("/scm/sales-orders/SO-12345")).toBe("/scm/sales-orders/:docNo");
  });

  test("an exact page wins over a :param one", () => {
    expect(staffPagePattern("/scm/sales-orders/new")).toBe("/scm/sales-orders/new");
    expect(staffPagePattern("/scm/sales-orders/maintenance")).toBe("/scm/sales-orders/maintenance");
  });

  test("public and unknown paths are not listed", () => {
    for (const path of ["/portal/case/abc/token", "/d/abc", "/d/scan", "/c/token", "/b/token", "/t/token", "/book/token", "/3pl", "/survey/token", "/reset/token", "/invite/token", "/privacy", "/no-such-page"]) {
      expect(staffPagePattern(path), path).toBeNull();
    }
  });
});

describe("phoneScreenName", () => {
  test("one name per kind of screen, without the document", () => {
    expect(phoneScreenName({ t: "tab" }, "orders", "/")).toBe("phone:tab/orders");
    expect(phoneScreenName({ t: "so-detail" }, "orders", "/")).toBe("phone:so-detail");
    expect(phoneScreenName({ t: "module-detail", key: "grns" }, "orders", "/")).toBe("phone:module-detail/grns");
    expect(phoneScreenName({ t: "overview", kind: "logistic" }, "orders", "/")).toBe("phone:overview/logistic");
  });

  test("a computer page inside the phone app carries its address until it is named for sending", () => {
    expect(phoneScreenName({ t: "staff-page" }, "orders", "/scm/grns/42")).toBe("phone:staff-page/scm/grns/42");
  });
});

test("only patterns are sent: ids are merged away and unlisted paths are dropped", () => {
  const row = (page: string, ms: number) => ({ page, device: "desktop" as const, n: 1, total_ms: ms, worst_ms: ms, slow_n: 0, stuck_n: 0 });
  const sent = toPatternRows([row("/scm/grns/1", 100), row("/scm/grns/2", 300), row("/no-such-page", 5), row("phone:staff-page/scm/grns/3", 7), row("phone:staff-page/nowhere", 7), row("phone:tab/orders", 9)]);
  expect(sent).toEqual([
    { ...row("/scm/grns/:id", 100), n: 2, total_ms: 400, worst_ms: 300 },
    row("phone:staff-page/scm/grns/:id", 7),
    row("phone:tab/orders", 9),
  ]);
});

test("the meter hears every request start and end, except the reports' own", async () => {
  let started = 0;
  let ended = 0;
  onRequestStarted(() => { started++; return () => { ended++; }; });
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/fails")) throw new Error("offline");
    return new Response("{}");
  });
  await correlatedFetch("/api/assr");
  await expect(correlatedFetch("/api/fails")).rejects.toThrow("offline");
  await correlatedFetch("/api/client-errors", { method: "POST" });
  await correlatedFetch("https://api.example/api/page-speed", { method: "POST" });
  expect([started, ended]).toEqual([2, 2]);
});
