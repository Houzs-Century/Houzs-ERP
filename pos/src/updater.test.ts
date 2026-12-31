import { afterEach, describe, expect, it, vi } from "vitest";
import { apiWorking, deviceApi } from "./api";
import { countsAsTouch, createUpdater, screenInUse, SIGN_OUT_LINE_AFTER_MS, type Screen, type Store, type UpdaterDeps } from "./updater";

const MIN = 60_000;

const memory = (): Store => {
  const kept = new Map<string, string>();
  return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v); }, removeItem: (k) => { kept.delete(k); } };
};

/** One window of the till. `session` outlives a reload, the updater does not. */
function till({ session = memory(), ageMs = 3 * 60 * MIN } = {}) {
  const world = { now: 1_000_000, visible: true, pending: 0, working: false, inUse: false, version: "build-2" as string | null };
  const reload = vi.fn();
  const check = vi.fn();
  const worker = { postMessage: vi.fn() };
  const deps: UpdaterDeps = {
    now: () => world.now, ageMs: () => ageMs, visible: () => world.visible,
    session: () => session, local: () => local,
    pendingSales: async () => world.pending, working: () => world.working, inUse: () => world.inUse,
    versionOf: async () => world.version, check, reload,
  };
  const local = memory();
  const u = createUpdater(deps);
  const pass = (ms: number) => { world.now += ms; };
  return {
    u, world, reload, check, worker, pass, session,
    /** At `screen`, with a newer version downloaded and waiting. */
    async at(screen: Screen) {
      await u.onScreen(screen);
      await u.onWaiting(worker);
      return this;
    },
    async leftAlone(ms: number) { pass(ms); await u.tick(); },
    async away(ms: number) {
      world.visible = false; await u.onVisibility();
      pass(ms);
      world.visible = true; await u.onVisibility();
    },
    /** The page was told to take the new version. */
    switched: () => worker.postMessage.mock.calls.some(([m]) => m.type === "SKIP_WAITING"),
  };
}

describe("the till takes a newer version by itself, on the login screen only", () => {
  it("after ten minutes left alone, and lands on the login screen again", async () => {
    const t = await till().at("login");
    await t.leftAlone(9 * MIN);
    expect(t.switched()).toBe(false);
    await t.leftAlone(MIN);
    expect(t.switched()).toBe(true);
    t.u.onControllerChange();
    expect(t.reload).toHaveBeenCalledTimes(1);
  });

  it("on coming back after two minutes, not after less", async () => {
    const t = await till().at("login");
    await t.away(MIN);
    expect(t.switched()).toBe(false);
    await t.away(2 * MIN);
    expect(t.switched()).toBe(true);
  });

  it("on coming back, when the download ends a little later", async () => {
    const t = till();
    await t.u.onScreen("login");
    await t.away(2 * MIN);
    await t.u.onWaiting(t.worker);
    expect(t.switched()).toBe(true);
  });

  it("on arriving at the login screen after a sign-out", async () => {
    const t = await till().at("sell");
    await t.u.onScreen("login");
    expect(t.switched()).toBe(true);
  });

  it("never while selling or in Settings, however long it is left", async () => {
    for (const screen of ["sell", "setup"] as const) {
      const t = await till().at(screen);
      await t.leftAlone(60 * MIN);
      await t.away(60 * MIN);
      expect(t.switched()).toBe(false);
    }
  });

  it.each([
    ["something typed or open on the screen", { inUse: true }],
    ["a save in flight or just finished", { working: true }],
    ["a sale not sent yet", { pending: 1 }],
    ["a version that does not name itself", { version: null }],
  ])("waits for %s", async (_what, state) => {
    const t = await till().at("login");
    Object.assign(t.world, state);
    await t.leftAlone(10 * MIN);
    await t.away(3 * MIN);
    expect(t.switched()).toBe(false);
    expect(t.reload).not.toHaveBeenCalled();
  });

  it("not within two hours of the last load", async () => {
    const t = await till({ ageMs: 119 * MIN }).at("sell");
    await t.u.onScreen("login");
    await t.leftAlone(10 * MIN);
    await t.away(3 * MIN);
    expect(t.switched()).toBe(false);
  });

  it("does not try again a version the page is still old after", async () => {
    const first = await till().at("login");
    await first.leftAlone(10 * MIN);
    const again = await till({ session: first.session }).at("login");
    await again.leftAlone(10 * MIN);
    expect(again.switched()).toBe(false);
    expect(again.u.newer()).toBe(true);
  });

  it("never reloads by itself when the tab cannot remember", async () => {
    const refused: Store = { getItem: () => null, setItem: () => { throw new Error("refused"); }, removeItem: () => {} };
    const t = await till({ session: refused }).at("login");
    await t.leftAlone(10 * MIN);
    expect(t.switched()).toBe(false);
  });
});

describe("a second window", () => {
  it("is not reloaded in the middle of a sale when another takes the new version", async () => {
    const t = await till().at("sell");
    t.u.onControllerChange();
    await t.leftAlone(60 * MIN);
    await t.away(60 * MIN);
    expect(t.reload).not.toHaveBeenCalled();
    await t.u.onScreen("login");
    expect(t.reload).toHaveBeenCalledTimes(1);
  });

  it("nor if the cashier signed in while the new version was taking over", async () => {
    const t = await till().at("login");
    await t.leftAlone(10 * MIN);
    await t.u.onScreen("sell");
    t.u.onControllerChange();
    expect(t.reload).not.toHaveBeenCalled();
  });
});

describe("what the person sees", () => {
  it("Refresh now takes it at once, and says when something would be lost", async () => {
    const t = await till({ ageMs: MIN }).at("login");
    expect(await t.u.unfinished()).toBe(false);
    t.world.pending = 2;
    expect(await t.u.unfinished()).toBe(true);
    t.u.restartNow();
    t.u.onControllerChange();
    expect(t.reload).toHaveBeenCalled();
  });

  it("asks a cashier to sign out only once the newer version has waited a day", async () => {
    const t = await till().at("sell");
    t.pass(SIGN_OUT_LINE_AFTER_MS - MIN);
    expect(t.u.newerForADay()).toBe(false);
    t.pass(MIN);
    expect(t.u.newerForADay()).toBe(true);
  });

  it("looks every two minutes while visible, never while hidden", async () => {
    const t = await till().at("login");
    t.check.mockClear();
    await t.leftAlone(MIN);
    expect(t.check).not.toHaveBeenCalled();
    await t.leftAlone(MIN);
    expect(t.check).toHaveBeenCalledTimes(1);
    t.world.visible = false;
    await t.leftAlone(10 * MIN);
    expect(t.check).toHaveBeenCalledTimes(1);
  });
});

describe("what counts as something on the screen", () => {
  type El = { tagName: string; type?: string; value?: string; isConnected?: boolean };
  const doc = (inputs: El[] = [], open: unknown = null, focused: El | null = null) =>
    ({ querySelector: () => open, querySelectorAll: (s: string) => (s.includes("input") ? inputs : []), activeElement: focused });

  it("nothing on a login screen as it opens, the email from last time included", () => {
    expect(screenInUse(doc([{ tagName: "INPUT", type: "email", value: "till@example.test" }, { tagName: "INPUT", type: "checkbox", value: "on" }]), [])).toBe(false);
  });
  it("typed text, a password, a PIN digit or dialog, a cursor in a field", () => {
    expect(screenInUse(doc([], null, null), [{ tagName: "INPUT", isConnected: true }])).toBe(true);
    expect(screenInUse(doc([{ tagName: "INPUT", type: "password", value: "x" }]), [])).toBe(true);
    expect(screenInUse(doc([], {}), [])).toBe(true);
    expect(screenInUse(doc([], null, { tagName: "INPUT" }), [])).toBe(true);
  });
});

describe("a request on its way", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
  it("counts as working until ten seconds after it is answered; a read does not", async () => {
    vi.useFakeTimers();
    let answer = () => {};
    vi.stubGlobal("fetch", () => new Promise<Response>((r) => { answer = () => r(new Response("{}")); }));
    const read = deviceApi.ping();
    expect(apiWorking(10_000)).toBe(false);
    answer();
    await read;
    const save = deviceApi.heartbeat("token-for-test", {});
    expect(apiWorking(10_000)).toBe(true);
    answer();
    await save;
    expect(apiWorking(10_000)).toBe(true);
    vi.advanceTimersByTime(10_001);
    expect(apiWorking(10_000)).toBe(false);
  });
});

describe("after a takeover that was held back", () => {
  it("a cashier signs in while the new version takes over: it is taken after the sign-out", async () => {
    const t = await till().at("login");
    await t.leftAlone(10 * MIN);
    await t.u.onScreen("sell");
    t.u.onControllerChange();
    await t.u.onScreen("login");
    expect(t.reload).toHaveBeenCalledTimes(1);
  });

  it("a name tapped while it takes over, then a sale: the window does not stay old for good", async () => {
    const t = await till().at("login");
    await t.leftAlone(10 * MIN);
    t.world.inUse = true;
    t.u.onControllerChange();
    expect(t.reload).not.toHaveBeenCalled();
    t.world.inUse = false;
    await t.u.onScreen("sell");
    await t.u.onScreen("login");
    expect(t.reload).toHaveBeenCalledTimes(1);
  });

  it("a takeover that never happened does not hold back a newer one", async () => {
    const t = await till().at("login");
    await t.leftAlone(10 * MIN);
    const newerWorker = { postMessage: vi.fn() };
    t.world.version = "build-3";
    await t.u.onWaiting(newerWorker);
    await t.leftAlone(10 * MIN);
    expect(newerWorker.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
  });
});

describe("a screen that has been touched", () => {
  it("is left alone on coming back and when idle, until the screen changes", async () => {
    const t = await till().at("login");
    t.u.onTouch();
    await t.away(3 * MIN);
    await t.leftAlone(10 * MIN);
    expect(t.switched()).toBe(false);
    expect(await t.u.unfinished()).toBe(false);
    await t.u.onScreen("sell");
    await t.u.onScreen("login");
    expect(t.switched()).toBe(true);
  });

  it("a click, a paste or a key in a field touches it; the bar, a link and a key outside do not", () => {
    const at = (inside: string[] = [], field = false) => ({
      closest: (s: string) => (inside.includes(s) ? {} : null),
      matches: () => field,
    });
    expect(countsAsTouch("click", at())).toBe(true);
    expect(countsAsTouch("paste", at())).toBe(true);
    expect(countsAsTouch("keydown", at([], true))).toBe(true);
    expect(countsAsTouch("keydown", at())).toBe(false);
    expect(countsAsTouch("click", at(["a[href]"]))).toBe(false);
    expect(countsAsTouch("click", at(["[data-update-bar]"]))).toBe(false);
  });
});

describe("a dialog", () => {
  const withDialog = (shown: boolean) => ({
    querySelector: () => null,
    querySelectorAll: (s: string) => (s === '[role="dialog"]' ? [{ checkVisibility: () => shown }] : []),
    activeElement: null,
  });
  it("counts only when it is displayed", () => {
    expect(screenInUse(withDialog(true), [])).toBe(true);
    expect(screenInUse(withDialog(false), [])).toBe(false);
  });
});
