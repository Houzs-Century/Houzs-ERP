import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let clock = 0;
const HOUR = 60 * 60_000;

async function openTab(updateReady = true) {
  vi.resetModules();
  const { useNewVersionOnPageChange } = await import("./useNewVersionOnPageChange");
  await import("../lib/newVersionMoments");
  const { correlatedFetch } = await import("../lib/requestCorrelation");
  const { holdUnsavedWork } = await import("../lib/unsavedWork");
  const { holdLeaveGuard } = await import("../lib/leaveGuard");
  const reload = vi.fn();
  window.history.replaceState(null, "", "/scm/purchase-invoices");
  const { rerender } = renderHook((p: { pathname: string; updateReady: boolean }) => { useNewVersionOnPageChange({ ...p, version: p.updateReady ? "new1" : null, reload }); }, {
    initialProps: { pathname: "/scm/purchase-invoices", updateReady: false },
  });
  const go = (pathname: string) => {
    window.history.replaceState(null, "", pathname);
    rerender({ pathname, updateReady });
  };
  await act(async () => { await vi.dynamicImportSettled(); });
  rerender({ pathname: "/scm/purchase-invoices", updateReady });
  return { go, reload, correlatedFetch, holdUnsavedWork, holdLeaveGuard };
}

describe("a tab left open takes the new version as another page opens", () => {
  beforeEach(() => {
    clock = 3 * HOUR;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    vi.spyOn(Date, "now").mockImplementation(() => performance.timeOrigin + clock);
    sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("not while the person stays on the page, once they open another", async () => {
    const { go, reload } = await openTab();
    expect(reload).not.toHaveBeenCalled();
    go("/scm/grns");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("not when there is no newer version, nor in a tab opened less than two hours ago", async () => {
    const current = await openTab(false);
    current.go("/scm/grns");
    expect(current.reload).not.toHaveBeenCalled();
    clock = 2 * HOUR - 1;
    const young = await openTab();
    young.go("/scm/grns");
    expect(young.reload).not.toHaveBeenCalled();
  });

  it("not on the way into a form, which may have been handed what was picked", async () => {
    const { go, reload } = await openTab();
    go("/scm/purchase-invoices/new");
    expect(reload).not.toHaveBeenCalled();
    go("/scm/purchase-invoices/from-grn");
    expect(reload).not.toHaveBeenCalled();
  });

  it("not while something is unsaved", async () => {
    const { go, reload, holdUnsavedWork, holdLeaveGuard } = await openTab();
    const saved = holdUnsavedWork();
    go("/scm/grns");
    saved();
    const released = holdLeaveGuard([], null);
    go("/scm/suppliers");
    expect(reload).not.toHaveBeenCalled();
    released();
    go("/scm/grns");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("not while a save is on its way, nor just after it", async () => {
    const { go, reload, correlatedFetch } = await openTab();
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => { answer = done; })));
    const save = correlatedFetch("/api/x", { method: "POST", body: "{}" });
    go("/scm/grns");
    expect(reload).not.toHaveBeenCalled();
    answer(new Response("{}"));
    await save;
    clock += 9_000;
    go("/scm/suppliers");
    expect(reload).not.toHaveBeenCalled();
    clock += 2_000;
    go("/scm/grns");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("the ping that says who is online does not count as a save", async () => {
    const { go, reload, correlatedFetch } = await openTab();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    await correlatedFetch("/api/presence/heartbeat", { method: "POST", body: "{}" });
    go("/scm/grns");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("not while an export the last page started is still being fetched, but the next page's own questions do not count", async () => {
    const { go, reload, correlatedFetch } = await openTab();
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    void correlatedFetch("/api/export");
    go("/scm/suppliers");
    expect(reload).toHaveBeenCalledTimes(1);
    clock += 1_500;
    go("/scm/grns");
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
}

describe("a tab the person stays on takes the new version when they are free", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(performance.timeOrigin + 3 * HOUR);
    sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    setHidden(false);
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function stay(version: string | null = "new1") {
    vi.resetModules();
    const { useNewVersionOnPageChange } = await import("./useNewVersionOnPageChange");
    const { watchFields } = await import("../mobile/workInProgress");
    await import("../lib/newVersionMoments");
    const { correlatedFetch } = await import("../lib/requestCorrelation");
    const stop = watchFields();
    const reload = vi.fn();
    const view = renderHook((p: { version: string | null; pathname: string }) => {
      useNewVersionOnPageChange({ updateReady: p.version !== null, version: p.version, pathname: p.pathname, reload });
    }, { initialProps: { version, pathname: "/" } });
    await act(async () => { await vi.dynamicImportSettled(); });
    return {
      reload,
      correlatedFetch,
      stop,
      found: (v: string) => view.rerender({ version: v, pathname: "/" }),
      open: (pathname: string, v: string | null) => view.rerender({ version: v, pathname }),
    };
  }
  const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  const away = (ms: number) => {
    setHidden(true);
    vi.setSystemTime(Date.now() + ms);
    setHidden(false);
  };

  it("applies on the way back after two minutes, not after less", async () => {
    const short = await stay();
    away(119_000);
    expect(short.reload).not.toHaveBeenCalled();
    away(120_000);
    expect(short.reload).toHaveBeenCalledTimes(1);
  });

  it("applies on the way back even when the version is read after the return", async () => {
    const tab = await stay(null);
    away(3 * 60_000);
    tab.found("new1");
    expect(tab.reload).toHaveBeenCalledTimes(1);
  });

  it("applies after ten idle minutes, and a touch starts the count again", async () => {
    const tab = await stay();
    wait(9 * 60_000);
    act(() => { document.dispatchEvent(new Event("pointerdown")); });
    wait(9 * 60_000);
    expect(tab.reload).not.toHaveBeenCalled();
    wait(90_000);
    expect(tab.reload).toHaveBeenCalledTimes(1);
  });

  it("never while hidden, and not in a tab younger than two hours", async () => {
    const tab = await stay();
    setHidden(true);
    wait(11 * 60_000);
    expect(tab.reload).not.toHaveBeenCalled();
    setHidden(false);
    cleanup();
    vi.setSystemTime(performance.timeOrigin + 60 * 60_000);
    const young = await stay();
    wait(11 * 60_000);
    expect(young.reload).not.toHaveBeenCalled();
  });

  it("does not try a version again that the page is still behind after loading", async () => {
    const first = await stay();
    wait(11 * 60_000);
    expect(first.reload).toHaveBeenCalledTimes(1);
    cleanup();
    const again = await stay();
    wait(30 * 60_000);
    away(5 * 60_000);
    expect(again.reload).not.toHaveBeenCalled();
  });

  it("never by itself when the store is refused", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("refused"); });
    const tab = await stay();
    wait(11 * 60_000);
    expect(tab.reload).not.toHaveBeenCalled();
  });

  const touch = (html: string, type: string) => act(() => {
    document.body.innerHTML = html;
    document.body.firstElementChild!.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  });

  it.each([
    ["a tap on a chip", "<button>Today</button>", "click"],
    ["a tick", '<input type="checkbox">', "change"],
    ["a key in a field", "<textarea></textarea>", "keydown"],
    ["the file picker", '<input type="file">', "click"],
    ["a paste", "<div></div>", "paste"],
    ["a drop", "<div></div>", "drop"],
  ])("after %s, waits until another screen is on show", async (_what, html, type) => {
    const tab = await stay(null);
    touch(html, type);
    document.body.innerHTML = "";
    tab.found("new1");
    wait(11 * 60_000);
    away(3 * 60_000);
    expect(tab.reload).not.toHaveBeenCalled();
    tab.open("/other", null);
    tab.open("/other", "new1");
    wait(11 * 60_000);
    expect(tab.reload).toHaveBeenCalledTimes(1);
  });

  it("is not held by following a link or scrolling", async () => {
    const tab = await stay();
    act(() => {
      document.body.innerHTML = '<a href="#x"><span>go</span></a>';
      document.querySelector("span")!.click();
      document.dispatchEvent(new Event("scroll"));
    });
    wait(11 * 60_000);
    expect(tab.reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["typed text", () => {
      document.body.innerHTML = '<input aria-label="Name">';
      const el = document.querySelector("input")!;
      el.focus();
      el.value = "Ali";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.blur();
    }],
    ["a picked file", () => {
      document.body.innerHTML = '<input type="file">';
      const el = document.querySelector("input")!;
      Object.defineProperty(el, "files", { value: [new File(["x"], "a.jpg")] });
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }],
    ["the cursor in a field", () => {
      document.body.innerHTML = "<textarea></textarea>";
      document.querySelector("textarea")!.focus();
    }],
    ["an open pop-up without a role", () => { document.body.innerHTML = '<div class="fixed inset-0"></div>'; }],
  ])("keeps %s", async (_what, make) => {
    const tab = await stay();
    act(() => { make(); });
    wait(11 * 60_000);
    away(3 * 60_000);
    expect(tab.reload).not.toHaveBeenCalled();
    tab.stop();
  });

  it("does not cut a save on its way", async () => {
    const tab = await stay();
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    void tab.correlatedFetch("/api/x", { method: "POST", body: "{}" });
    wait(11 * 60_000);
    away(3 * 60_000);
    expect(tab.reload).not.toHaveBeenCalled();
  });

  it("takes a second release on an untouched page after a click made before this load", async () => {
    Object.defineProperty(navigator, "userActivation", { configurable: true, value: { hasBeenActive: true } });
    try {
      const first = await stay();
      wait(11 * 60_000);
      expect(first.reload).toHaveBeenCalledTimes(1);
      cleanup();
      const second = await stay("new2");
      wait(11 * 60_000);
      expect(second.reload).toHaveBeenCalledTimes(1);
    } finally {
      Reflect.deleteProperty(navigator, "userActivation");
    }
  });

  it("counts a tap made before the moments arrived", async () => {
    vi.resetModules();
    const { useNewVersionOnPageChange } = await import("./useNewVersionOnPageChange");
    const reload = vi.fn();
    document.body.innerHTML = "<button>Today</button>";
    renderHook(() => { useNewVersionOnPageChange({ updateReady: true, version: "new1", pathname: "/", reload }); });
    act(() => { document.querySelector("button")!.click(); });
    await act(async () => { await vi.dynamicImportSettled(); });
    wait(11 * 60_000);
    expect(reload).not.toHaveBeenCalled();
  });

  it("asks for the moments again when they did not arrive the first time", async () => {
    vi.resetModules();
    const actual = await vi.importActual<object>("../lib/newVersionMoments");
    let missed = 0;
    vi.doMock("../lib/newVersionMoments", () => {
      if (missed++ === 0) throw new Error("missing");
      return actual;
    });
    try {
      const { useNewVersionOnPageChange } = await import("./useNewVersionOnPageChange");
      const reload = vi.fn();
      const view = renderHook((p: { version: string | null }) => {
        useNewVersionOnPageChange({ updateReady: p.version !== null, version: p.version, pathname: "/", reload });
      }, { initialProps: { version: null as string | null } });
      await act(async () => { await vi.dynamicImportSettled(); });
      view.rerender({ version: "new1" });
      await act(async () => { await vi.dynamicImportSettled(); });
      wait(11 * 60_000);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.doUnmock("../lib/newVersionMoments");
    }
  });
});
