import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { latestBuildIdFrom, useVersionCheck } from "./useVersionCheck";

describe("useVersionCheck build-id parsing", () => {
  it("reads the build id", () => {
    expect(latestBuildIdFrom('{"version":"mucdr5ss"}')).toBe("mucdr5ss");
  });

  it("never reads anything else as a new build, such as the page a site without the file answers with", () => {
    expect(latestBuildIdFrom('<!doctype html><meta name="houzs-build-id" content="mucdr5ss">')).toBeNull();
    for (const body of ["", "null", "{}", '{"version":""}', '{"version":5}']) expect(latestBuildIdFrom(body)).toBeNull();
  });
});

describe("useVersionCheck detection window", () => {
  const BOOT_ID = "boot0000";
  const versionFile = (version: string) => JSON.stringify({ version });
  const fetchMock = vi.fn();
  let bootMeta: HTMLMetaElement;
  let lastUpdateReady = false;

  function Harness({ routeKey }: { routeKey: string }) {
    lastUpdateReady = useVersionCheck({ routeKey }).updateReady;
    return null;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    lastUpdateReady = false;
    bootMeta = document.createElement("meta");
    bootMeta.name = "houzs-build-id";
    bootMeta.content = BOOT_ID;
    document.head.appendChild(bootMeta);
    fetchMock.mockReset().mockResolvedValue({
      ok: true,
      text: async () => versionFile(BOOT_ID),
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    bootMeta.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const flush = async () => {
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
  };

  it("keeps checking after a new build, so a later one is heard of", async () => {
    fetchMock.mockResolvedValue({ ok: true, text: async () => versionFile("new1") });
    let version: string | null = null;
    render(createElement(() => {
      version = useVersionCheck({ routeKey: "/a" }).version;
      return null;
    }));
    await flush();
    expect(version).toBe("new1");
    fetchMock.mockResolvedValue({ ok: true, text: async () => versionFile("new2") });
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(version).toBe("new2");
  });

  it("checks once on mount, not twice", async () => {
    render(createElement(Harness, { routeKey: "/scm/sales-orders" }));
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("polls once a minute, not once every five", async () => {
    render(createElement(Harness, { routeKey: "/scm/sales-orders" }));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(60_000);
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("checks on navigation, without waiting for the next tick of the poll", async () => {
    const view = render(createElement(Harness, { routeKey: "/scm/sales-orders" }));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    view.rerender(createElement(Harness, { routeKey: "/scm/purchase-invoices" }));
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not restart the poll clock on every navigation", async () => {
    const view = render(createElement(Harness, { routeKey: "/a" }));
    await flush();

    for (const path of ["/b", "/c", "/d"]) {
      await act(async () => {
        vi.advanceTimersByTime(20_000);
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
      });
      view.rerender(createElement(Harness, { routeKey: path }));
      await flush();
    }

    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("flags updateReady when a newer build is live, from the small file and not the page", async () => {
    fetchMock.mockResolvedValue({ ok: true, text: async () => versionFile("newbuild9") });
    render(createElement(Harness, { routeKey: "/scm/sales-orders" }));
    await flush();

    expect(lastUpdateReady).toBe(true);
    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/^\/version\.json\?/);
  });
});
