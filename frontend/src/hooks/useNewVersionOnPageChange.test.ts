import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let clock = 0;
const HOUR = 60 * 60_000;

async function openTab(updateReady = true) {
  vi.resetModules();
  const { useNewVersionOnPageChange } = await import("./useNewVersionOnPageChange");
  const { correlatedFetch } = await import("../lib/requestCorrelation");
  const { holdUnsavedWork } = await import("../lib/unsavedWork");
  const { holdLeaveGuard } = await import("../lib/leaveGuard");
  const reload = vi.fn();
  window.history.replaceState(null, "", "/scm/purchase-invoices");
  const { rerender } = renderHook((p: { pathname: string; updateReady: boolean }) => { useNewVersionOnPageChange({ ...p, reload }); }, {
    initialProps: { pathname: "/scm/purchase-invoices", updateReady: false },
  });
  const go = (pathname: string) => {
    window.history.replaceState(null, "", pathname);
    rerender({ pathname, updateReady });
  };
  rerender({ pathname: "/scm/purchase-invoices", updateReady });
  return { go, reload, correlatedFetch, holdUnsavedWork, holdLeaveGuard };
}

describe("a tab left open takes the new version as another page opens", () => {
  beforeEach(() => {
    clock = 3 * HOUR;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
  });
  afterEach(() => {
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
