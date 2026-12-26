import { afterEach, describe, expect, test, vi } from "vitest";
import { phoneScreenName, staffPagePattern } from "./pageSpeedApp";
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

  test("public surfaces and unknown paths are not measured", () => {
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

  test("a computer page inside the phone app is named by its pattern", () => {
    expect(phoneScreenName({ t: "staff-page" }, "orders", "/scm/grns/42")).toBe("phone:staff-page/scm/grns/:id");
    expect(phoneScreenName({ t: "staff-page" }, "orders", "/no-such-page")).toBeNull();
  });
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
