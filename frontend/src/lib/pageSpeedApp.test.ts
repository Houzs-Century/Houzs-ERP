import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { phoneScreenName } from "./phoneScreenName";
import { staffPagePattern, toPatternRequests, toPatternRows } from "./pageSpeedPages";
import { correlatedFetch } from "./requestCorrelation";
import { onRequestStarted } from "./requestMeter";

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

describe("openPhoneScreen", () => {
  async function boot(phoneShell: boolean, before: string[] = []) {
    vi.resetModules();
    vi.stubEnv("PROD", true);
    localStorage.setItem("auth:token", "test-token");
    const openPage = vi.fn();
    const flush = vi.fn();
    const heard: (number | null)[] = [];
    vi.doMock("./pageSpeed", () => ({ startPageSpeed: () => ({ openPage, flush, requestStarted: () => (serverMs: number | null) => heard.push(serverMs) }) }));
    const { installPageSpeed, openPhoneScreen } = await import("./pageSpeedStart");
    const ready = installPageSpeed({ phoneShell: () => phoneShell });
    for (const name of before) openPhoneScreen(name);
    await ready;
    return { openPhoneScreen, openPage, flush, heard };
  }

  afterEach(() => {
    vi.doUnmock("./pageSpeed");
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
    localStorage.clear();
  });

  test("the server's time is read from the answer's header", async () => {
    const { heard } = await boot(true);
    const fresh = await import("./requestCorrelation");
    vi.stubGlobal("fetch", async () => new Response("{}", { headers: { "Server-Timing": "app;dur=9, edge;dur=61" } }));
    await fresh.correlatedFetch("/api/assr");
    expect(heard).toEqual([61]);
  });

  test("the first screen counts from the page load, later ones from when they open", async () => {
    const { openPhoneScreen, openPage } = await boot(true);
    openPhoneScreen("phone:tab/orders");
    openPhoneScreen("phone:search");
    expect(openPage.mock.calls).toEqual([["phone:tab/orders", 0], ["phone:search", undefined]]);
  });

  test("a screen that opened before the meter was there is still timed, from the right moment", async () => {
    const one = await boot(true, ["phone:tab/orders"]);
    expect(one.openPage.mock.calls).toEqual([["phone:tab/orders", 0]]);
    const two = await boot(true, ["phone:tab/orders", "phone:search"]);
    expect(two.openPage.mock.calls).toEqual([["phone:search", expect.any(Number)]]);
    expect(two.openPage.mock.calls[0][1]).toBeGreaterThan(0);
  });

  test("time on the sign-in screen or on the computer layout is not the first screen's", async () => {
    const signedInAgain = await boot(true);
    const { clearAuthToken, writeAuthToken } = await import("./authToken");
    clearAuthToken();
    expect(signedInAgain.flush, "signing out empties the sums").toHaveBeenCalledTimes(1);
    writeAuthToken("another-token");
    signedInAgain.openPhoneScreen("phone:tab/orders");
    expect(signedInAgain.openPage.mock.calls).toEqual([["phone:tab/orders", undefined]]);

    const turnedUpright = await boot(false);
    turnedUpright.openPhoneScreen("phone:tab/orders");
    expect(turnedUpright.openPage.mock.calls).toEqual([["phone:tab/orders", undefined]]);
  });

  test("a screen that opens in a hidden tab is not timed, and hidden time is not counted", async () => {
    const { openPhoneScreen, openPage } = await boot(true);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    openPhoneScreen("phone:tab/orders");
    expect(openPage).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    state.mockReturnValue("visible");
    openPhoneScreen("phone:tab/orders");
    expect(openPage.mock.calls).toEqual([["phone:tab/orders", undefined]]);
  });
});

test("the leave guard hears Back before the meter, so a Back it stops is not a page opening", () => {
  const main = readFileSync(join(__dirname, "../main.tsx"), "utf8");
  const guard = main.search(/^listenForBackFirst\(\);/m);
  expect(guard).toBeGreaterThan(-1);
  expect(main.indexOf("installPageSpeed({")).toBeGreaterThan(guard);
});

const partsOf = (ms: number) => ({ server_ms: ms, network_ms: 0, code_ms: 0, slow_ms: 0, slow_server_ms: 0, slow_network_ms: 0, slow_code_ms: 0 });

test("only patterns are sent: ids are merged away and unlisted paths are dropped", () => {
  const row = (page: string, ms: number) => ({ page, device: "desktop" as const, n: 1, total_ms: ms, worst_ms: ms, slow_n: 0, stuck_n: 0, parts: partsOf(ms) });
  const sent = toPatternRows([row("/scm/grns/1", 100), row("/scm/grns/2", 300), row("/no-such-page", 5), row("phone:staff-page/scm/grns/3", 7), row("phone:staff-page/nowhere", 7), row("phone:tab/orders", 9)]);
  expect(sent).toEqual([
    { ...row("/scm/grns/:id", 100), n: 2, total_ms: 400, worst_ms: 300, parts: partsOf(400) },
    row("phone:staff-page/scm/grns/:id", 7),
    row("phone:tab/orders", 9),
  ]);
});

test("a slow request is sent under its page's pattern, and one from an unlisted page is only counted", () => {
  const slow = { page: "/scm/grns/42", device: "desktop" as const, path: "/api/scm/grns/:id", slow_n: 1, failed_n: 0, worst_ms: 4000 };
  const sent = toPatternRequests({ n: 9, over_1500: 2, over_2000: 2, failed_n: 0, slow: [slow, { ...slow, page: "/no-such-page/secret" }] });
  expect(sent).toEqual({ n: 9, over_1500: 2, over_2000: 2, failed_n: 0, slow: [{ ...slow, page: "/scm/grns/:id" }] });
});

test("requests still out when the meter arrives are handed to it, finished ones are not", async () => {
  vi.resetModules();
  const fresh = await import("./requestCorrelation");
  const taking = await import("./requestMeter");
  const done = fresh.countAsRequest("request");
  const out = fresh.countAsRequest("code");
  done("app;dur=40");
  expect(taking.endedBeforeTheMeter()).toEqual([{ kind: "request", from: expect.any(Number), to: expect.any(Number), timing: "app;dur=40" }]);
  const seen: string[] = [];
  taking.onRequestStarted((kind) => { seen.push(`start ${kind}`); return () => seen.push("end"); });
  expect(seen).toEqual(["start code"]);
  out(null);
  expect(seen).toEqual(["start code", "end"]);
  expect(taking.endedBeforeTheMeter()).toEqual([]);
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
