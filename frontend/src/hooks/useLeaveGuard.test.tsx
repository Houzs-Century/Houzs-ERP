import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useGuardedBack, useLeaveGuard, useSaveOnLeave } from "./useLeaveGuard";
import { confirmLeaving, leaveGuardActive, resetLeaveGuardForTests, setLeaveGuardAsker, type LeaveAnswer } from "../lib/leaveGuard";
import { leavesPlace } from "../lib/leaveGuardPlace";
import { hasUnsavedWork } from "../lib/unsavedWork";

afterEach(() => resetLeaveGuardForTests());

const nowhere = { pathname: "/", search: "" };

describe("useLeaveGuard", () => {
  it("holds while dirty, for leaving and for automatic reloads, and lets go when clean", () => {
    const { rerender } = renderHook(({ dirty }) => useLeaveGuard(dirty, null), { initialProps: { dirty: false } });
    expect(leaveGuardActive()).toBe(false);
    rerender({ dirty: true });
    expect(leaveGuardActive()).toBe(true);
    expect(hasUnsavedWork(nowhere)).toBe(true);
    rerender({ dirty: false });
    expect(leaveGuardActive()).toBe(false);
    expect(hasUnsavedWork(nowhere)).toBe(false);
  });

  it("allowLeave lets go at once, before the dirty flag catches up", () => {
    const { result } = renderHook(() => useLeaveGuard(true, null));
    expect(leaveGuardActive()).toBe(true);
    act(() => result.current.allowLeave());
    expect(leaveGuardActive()).toBe(false);
    expect(hasUnsavedWork(nowhere)).toBe(false);
  });
});

describe("useSaveOnLeave", () => {
  const page = { pathname: "/scm/accounting", search: "?tab=pl&from=2026-11-01" };

  it("holds while dirty, on the parameters that name the page", () => {
    const work = { save: async () => true, discard: () => {} };
    const { rerender } = renderHook(({ dirty }) => useSaveOnLeave(dirty, ["tab"], work), { initialProps: { dirty: true } });
    expect(hasUnsavedWork(nowhere)).toBe(true);
    expect(leavesPlace(page, { pathname: page.pathname, search: "?tab=bs" })).toBe(true);
    expect(leavesPlace(page, { pathname: page.pathname, search: "?tab=pl&from=2026-12-01" })).toBe(false);
    rerender({ dirty: false });
    expect(leaveGuardActive()).toBe(false);
    expect(hasUnsavedWork(nowhere)).toBe(false);
  });

  it("saves with what the page has at the moment of leaving, not what it had when it turned dirty", async () => {
    const first = vi.fn(async () => true);
    const latest = vi.fn(async () => true);
    setLeaveGuardAsker(async () => "save");
    const { rerender } = renderHook(({ save }) => useSaveOnLeave(true, ["tab"], { save, discard: () => {} }), { initialProps: { save: first } });
    rerender({ save: latest });
    await act(async () => { expect(await confirmLeaving()).toBe(true); });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
  });
});

describe("useGuardedBack (the mobile screens' own Back)", () => {
  it("goes straight back when nothing is held", async () => {
    const onBack = vi.fn();
    const { result } = renderHook(() => useGuardedBack(onBack));
    await act(async () => result.current());
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("asks while a form is dirty, and stays when the person says stay", async () => {
    const ask = vi.fn(async (): Promise<LeaveAnswer> => "stay");
    setLeaveGuardAsker(ask);
    const onBack = vi.fn();
    renderHook(() => useLeaveGuard(true, null));
    const { result } = renderHook(() => useGuardedBack(onBack));
    await act(async () => result.current());
    expect(ask).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("goes back when the person chooses to leave", async () => {
    setLeaveGuardAsker(async () => "discard");
    const onBack = vi.fn();
    renderHook(() => useLeaveGuard(true, null));
    const { result } = renderHook(() => useGuardedBack(onBack));
    await act(async () => result.current());
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
