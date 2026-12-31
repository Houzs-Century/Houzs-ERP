import { expect, test, vi } from "vitest";
import { afterPaintOrWait, createPageSpeed, FRAME_WAIT_MS, startPageSpeed, type PageSpeedRow } from "./pageSpeed";
import type { Wait, WaitKind } from "./pageSplit";

const timesOf = (rows: PageSpeedRow[]) => rows.map(({ parts: _parts, ...times }) => times);

function rig(earlier: Wait[] = []) {
  let clock = 0, id = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const sent: { rows: PageSpeedRow[]; leaving: boolean }[] = [];
  let phone = false;
  const meter = createPageSpeed({
    earlier,
    send: (rows, leaving) => sent.push({ rows, leaving }),
    isPhone: () => phone,
    now: () => clock,
    afterPaint: (run) => { const at = clock + 20; timers.set(++id, { at, run }); },
    setTimer: (run, ms) => { timers.set(++id, { at: clock + ms, run }); return id; },
    clearTimer: (t) => timers.delete(t as number),
  });
  const speed = {
    ...meter,
    requestStarted: (kind: WaitKind = "request") => {
      const end = meter.requestStarted(kind, clock);
      return (serverMs: number | null = null) => end(serverMs);
    },
  };
  const pass = (ms: number) => {
    const end = clock + ms;
    for (;;) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0]).at(0);
      if (!next) break;
      timers.delete(next[0]); clock = next[1].at; next[1].run();
    }
    clock = end;
  };
  const rows = () => { sent.length = 0; speed.flush(false); return timesOf(sent[0]?.rows ?? []); };
  const parts = () => { sent.length = 0; speed.flush(false); return sent[0].rows[0].parts; };
  return { speed, pass, rows, parts, sent, setPhone: (v: boolean) => { phone = v; } };
}

test("a page is timed until its last request is answered and drawn", () => {
  const r = rig();
  r.speed.openPage("/orders");
  const a = r.speed.requestStarted();
  r.pass(800); const b = r.speed.requestStarted(); a();
  r.pass(1200); b();
  r.pass(600);
  expect(r.rows()).toEqual([{ page: "/orders", device: "desktop", n: 1, total_ms: 2020, worst_ms: 2020, slow_n: 0, stuck_n: 0 }]);
});

test("requests that follow within half a second belong to the page, later polls do not", () => {
  const r = rig();
  r.speed.openPage("/a");
  const a = r.speed.requestStarted(); r.pass(100); a();
  r.pass(300); const b = r.speed.requestStarted(); r.pass(1000); b();
  r.pass(600);
  const poll = r.speed.requestStarted(); r.pass(9000); poll(); r.pass(1000);
  const [row] = r.rows();
  expect(row.n).toBe(1); expect(row.total_ms).toBe(1420);
});

test("a page with nothing to load is timed until it is drawn", () => {
  const r = rig();
  r.speed.openPage("/plain"); r.pass(600);
  expect(r.rows()[0].total_ms).toBe(20);
});

test("over 3 seconds is slow, 15 seconds is stuck, and it gives up after a minute", () => {
  const r = rig();
  r.speed.openPage("/a"); const a = r.speed.requestStarted(); r.pass(3500); a(); r.pass(600);
  r.speed.openPage("/a"); const b = r.speed.requestStarted(); r.pass(16_000); b(); r.pass(600);
  r.speed.openPage("/a"); r.speed.requestStarted(); r.pass(70_000);
  expect(r.rows()).toEqual([{ page: "/a", device: "desktop", n: 3, total_ms: 3520 + 16_020 + 60_000, worst_ms: 60_000, slow_n: 3, stuck_n: 2 }]);
});

test("leaving a page that is still loading counts only when the wait was real", () => {
  const r = rig();
  r.speed.openPage("/a"); const a = r.speed.requestStarted(); r.pass(1000);
  r.speed.openPage("/b"); r.speed.requestStarted(); r.pass(4000);
  r.speed.openPage("/c"); a(); r.pass(600);
  expect(r.rows().map((x) => [x.page, x.total_ms, x.slow_n])).toEqual([["/b", 4000, 1], ["/c", 20, 0]]);
});

test("a request of the page before does not hold up the next page", () => {
  const r = rig();
  r.speed.openPage("/a"); const old = r.speed.requestStarted(); r.pass(200);
  r.speed.openPage("/b"); r.pass(300); old(); old(); r.pass(600);
  expect(r.rows().map((x) => [x.page, x.total_ms])).toEqual([["/b", 20]]);
});

test("a hidden tab drops what it was timing and sends the rest", () => {
  const r = rig();
  r.speed.openPage("/a"); r.pass(600);
  r.speed.openPage("/b"); r.speed.requestStarted(); r.pass(100);
  r.speed.tabHidden();
  expect(r.sent.length).toBe(1); expect(r.sent[0].leaving).toBe(true);
  expect(r.sent[0].rows.map((x) => x.page)).toEqual(["/a"]);
  r.pass(90_000); expect(r.rows()).toEqual([]);
});

test("phone and desktop are kept apart, a page that is not measured leaves nothing", () => {
  const r = rig();
  r.speed.openPage("/a"); r.pass(600); r.setPhone(true);
  r.speed.openPage("/a"); r.pass(600);
  r.speed.openPage(null); r.speed.requestStarted()(); r.pass(5000);
  expect(r.rows().map((x) => [x.device, x.n])).toEqual([["desktop", 1], ["phone", 1]]);
});

test("a wait is never longer than a minute, also when the computer slept in between", () => {
  const r = rig();
  r.speed.openPage("/a", -8 * 3_600_000); r.pass(600);
  expect(r.rows()[0].total_ms).toBe(60_000);
});

test("the first load counts from the start of the page load", () => {
  const r = rig();
  r.pass(1500); r.speed.openPage("/a", 0); r.pass(600);
  expect(r.rows()[0].total_ms).toBe(1520);
});

test("a redirect goes on under the new name and keeps the time already waited", () => {
  const r = rig();
  r.speed.openPage("/", 0); r.pass(400); r.speed.renamePage("/home"); r.pass(600);
  expect(r.rows().map((x) => [x.page, x.n])).toEqual([["/home", 1]]);
  r.speed.openPage("/a"); r.speed.renamePage(null); r.pass(5000);
  expect(r.rows()).toEqual([]);
});

test("in the browser: a click to another page is timed, a filter in the address is not, and a fault never stops the click", () => {
  let clock = 0;
  const heard: Record<string, (() => void)[]> = {};
  const frames: (() => void)[] = [];
  const timers: ((() => void) | null)[] = [];
  const listen = (on: string) => (name: string, run: () => void) => { (heard[on + name] ??= []).push(run); };
  const calls: unknown[] = [];
  const location = { pathname: "/start" };
  const go = (...a: [unknown, string, string]) => { calls.push(a); location.pathname = a[2].split("?")[0]; };
  const history = { pushState: go, replaceState: go };
  const document = { hidden: false, addEventListener: listen("doc ") };
  vi.stubGlobal("location", location);
  vi.stubGlobal("history", history);
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { addEventListener: listen("win "), setInterval: () => 0, clearTimeout: (i: number) => { timers[i] = null; }, setTimeout: (run: () => void) => timers.push(run) - 1 });
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  const settle = () => { while (frames.length) frames.shift()!(); timers.splice(0).forEach((run) => run?.()); };
  try {
    const sent: PageSpeedRow[] = [];
    startPageSpeed({
      earlier: [],
      isPhone: () => false,
      pageOf: (p) => { if (p === "/broken") throw new Error("no"); return p.replace(/\/\d+/g, "/:id"); },
      send: (rows) => { sent.push(...rows); throw new Error("offline"); },
    });
    clock = 700; settle();
    clock = 1000; history.pushState(null, "", "/orders/12");
    clock = 1300; settle();
    history.pushState(null, "", "/orders/12?status=open"); settle();
    history.pushState(null, "", "/broken"); settle();
    document.hidden = true;
    heard["doc visibilitychange"].forEach((run) => run());
    expect(sent.map((x) => [x.page, x.n, x.total_ms])).toEqual([["/start", 1, 700], ["/orders/:id", 1, 300]]);
    expect(calls.length, "every click went through").toBe(3);
    history.replaceState(null, "", "/orders/13"); settle();
    heard["win pagehide"].forEach((run) => run());
    expect(sent.length, "a page opened in a hidden tab is not timed").toBe(2);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

test("a window that is not drawn goes on after a short wait, and a drawn one goes on once", () => {
  const frames: (() => void)[] = [], timers: { run: () => void; ms: number }[] = [];
  const run = vi.fn();
  const wait = () => afterPaintOrWait((f) => frames.push(f), (f, ms) => timers.push({ run: f, ms }), run);
  wait();
  expect(run).not.toHaveBeenCalled();
  expect(timers[0].ms).toBe(FRAME_WAIT_MS);
  timers[0].run();
  expect(run).toHaveBeenCalledTimes(1);
  frames[0](); frames[1]();
  expect(run).toHaveBeenCalledTimes(1);
});

test("an opening tells where its time went, and the slow ones are also added up alone", () => {
  const r = rig();
  r.speed.openPage("/a"); const a = r.speed.requestStarted(); r.pass(1000); a(400); r.pass(600);
  r.speed.openPage("/a"); const page = r.speed.requestStarted("code"); r.pass(1000); page();
  const b = r.speed.requestStarted(); r.pass(3000); b(500); r.pass(600);
  expect(r.parts()).toEqual({
    server_ms: 900, network_ms: 3100, code_ms: 1000,
    slow_ms: 4020, slow_server_ms: 500, slow_network_ms: 2500, slow_code_ms: 1000,
  });
});

test("the first opening knows what was waited for before the meter and before its screen had a name", () => {
  const r = rig([{ kind: "code", from: 0, to: 300, serverMs: null }]);
  r.pass(400); const me = r.speed.requestStarted(); r.pass(400); me(100);
  r.speed.openPage("phone:tab/a", 0); r.pass(600);
  expect(r.parts()).toMatchObject({ server_ms: 100, network_ms: 300, code_ms: 300 });
  r.speed.openPage("phone:tab/a"); r.pass(600);
  expect(r.parts()).toMatchObject({ server_ms: 0, network_ms: 0, code_ms: 0 });
});

test("an opening cut at a minute is not split into more than a minute", () => {
  const r = rig();
  r.speed.openPage("/a"); const a = r.speed.requestStarted("code"); r.pass(70_000); a();
  expect(r.parts()).toMatchObject({ code_ms: 60_000, slow_ms: 60_000, slow_code_ms: 60_000 });
});
