// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY_CHECK_MS, useFollowing, useOnNewDay, useOpenedOn, useToday } from "./useToday";

const LAST_MINUTE_OF_2026 = new Date("2026-12-31T15:59:30Z");
let hidden = false;

beforeEach(() => {
  hidden = false;
  vi.useFakeTimers();
  vi.setSystemTime(LAST_MINUTE_OF_2026);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => (hidden ? "hidden" : "visible"));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

describe("useToday over New Year in Malaysia", () => {
  it("turns from 31 December to 1 January with nobody touching the screen", () => {
    const { result } = renderHook(() => useToday());
    expect(result.current).toBe("2026-12-31");
    wait(30_000 + DAY_CHECK_MS);
    expect(result.current).toBe("2027-01-01");
  });

  it("catches up when a tab left in the background is looked at again", () => {
    const { result } = renderHook(() => useToday());
    hidden = true;
    wait(9 * 3600_000);
    expect(result.current).toBe("2026-12-31");
    hidden = false;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(result.current).toBe("2027-01-01");
  });

  it("stops its clock when the last screen closes", () => {
    const a = renderHook(() => useToday());
    const b = renderHook(() => useToday());
    a.unmount();
    expect(vi.getTimerCount()).toBe(1);
    b.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("useOpenedOn", () => {
  it("stays on December over midnight", () => {
    const { result } = renderHook(() => useOpenedOn(useToday().slice(0, 7)));
    wait(60_000);
    expect(result.current).toBe("2026-12");
  });
});

describe("useFollowing", () => {
  const month = () => renderHook(() => useFollowing(useToday().slice(0, 7)));

  it("moves from December to January when left on this month", () => {
    const { result } = month();
    wait(60_000);
    expect(result.current[0]).toBe("2027-01");
  });

  it("keeps another month that was picked", () => {
    const { result } = month();
    act(() => result.current[1]("2026-10"));
    wait(60_000);
    expect(result.current[0]).toBe("2026-10");
  });

  it("follows again once this month is picked back", () => {
    const { result } = month();
    act(() => result.current[1]("2026-10"));
    act(() => result.current[1]("2026-12"));
    wait(60_000);
    expect(result.current[0]).toBe("2027-01");
  });
});

it("useOnNewDay runs once, with the day that ended", () => {
  const run = vi.fn();
  renderHook(() => useOnNewDay(useToday(), run));
  wait(20_000);
  expect(run).not.toHaveBeenCalled();
  wait(10 * 60_000);
  expect(run.mock.calls).toEqual([["2026-12-31"]]);
});
