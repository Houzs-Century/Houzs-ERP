import { afterEach, describe, expect, it, vi } from "vitest";
import {
  allowNextUnload,
  confirmLeaving,
  holdLeaveGuard,
  leaveGuardActive,
  pinPlace,
  resetLeaveGuardForTests,
  setLeaveGuardAsker,
  shouldBlockUnload,
  type GuardedWork,
  type LeaveAnswer,
  type Unsaved,
} from "./leaveGuard";
import { leavesPlace } from "./leaveGuardPlace";

afterEach(() => resetLeaveGuardForTests());

describe("leavesPlace", () => {
  it("another path is leaving; a trailing slash is not", () => {
    expect(leavesPlace({ pathname: "/scm/grns/new", search: "" }, { pathname: "/scm/grns" })).toBe(true);
    expect(leavesPlace({ pathname: "/scm/grns/new", search: "" }, { pathname: "/scm/grns/new/" })).toBe(false);
  });

  it("a query change is the same place unless a holder named that parameter", () => {
    const from = { pathname: "/scm/credit-notes", search: "?form=new" };
    expect(leavesPlace(from, { pathname: "/scm/credit-notes", search: "" })).toBe(false);
    const release = holdLeaveGuard(["form"], null);
    expect(leavesPlace(from, { pathname: "/scm/credit-notes", search: "" })).toBe(true);
    expect(leavesPlace(from, { pathname: "/scm/credit-notes", search: "?form=new&type=debit" })).toBe(false);
    release();
  });
});

describe("while the sign-in covers the page", () => {
  it("nothing leaves the page and nobody is asked; closing the browser tab stays free", async () => {
    const ask = vi.fn(async (): Promise<LeaveAnswer> => "discard");
    setLeaveGuardAsker(ask);
    const release = pinPlace();
    expect(leaveGuardActive()).toBe(true);
    expect(await confirmLeaving()).toBe(false);
    expect(shouldBlockUnload()).toBe(false);
    release();
    expect(ask).not.toHaveBeenCalled();
    expect(leaveGuardActive()).toBe(false);
    expect(await confirmLeaving()).toBe(true);
  });
});

describe("confirmLeaving", () => {
  it("nothing held: yes, without asking", async () => {
    const ask = vi.fn(async (): Promise<LeaveAnswer> => "stay");
    setLeaveGuardAsker(ask);
    expect(await confirmLeaving()).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it("two callers at once share one question; leaving drops every holder", async () => {
    let answer: (v: LeaveAnswer) => void = () => {};
    const ask = vi.fn(() => new Promise<LeaveAnswer>((r) => { answer = r; }));
    setLeaveGuardAsker(ask);
    holdLeaveGuard([], null);
    holdLeaveGuard([], null);
    const a = confirmLeaving();
    const b = confirmLeaving();
    answer("discard");
    expect(await a).toBe(true);
    expect(await b).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(leaveGuardActive()).toBe(false);
  });

  it("staying keeps the holders", async () => {
    setLeaveGuardAsker(async () => "stay");
    holdLeaveGuard([], null);
    expect(await confirmLeaving()).toBe(false);
    expect(leaveGuardActive()).toBe(true);
  });

  describe("work that can be saved on the way out", () => {
    const work = (saves: boolean) => ({ save: vi.fn(async () => saves), discard: vi.fn() });
    const leaveWith = async (answer: LeaveAnswer, w: GuardedWork, typed: boolean) => {
      const ask = vi.fn(async (_unsaved: Unsaved): Promise<LeaveAnswer> => answer);
      setLeaveGuardAsker(ask);
      holdLeaveGuard([], w);
      if (typed) holdLeaveGuard([], null);
      const left = await confirmLeaving();
      return { left, asked: ask.mock.calls.map(([unsaved]) => unsaved) };
    };

    it("says what is unsaved: rows moved, or something typed as well", async () => {
      expect((await leaveWith("stay", work(true), false)).asked).toEqual([{ typed: false, moved: true }]);
      resetLeaveGuardForTests();
      expect((await leaveWith("stay", work(true), true)).asked).toEqual([{ typed: true, moved: true }]);
    });

    it("saved first, then left", async () => {
      const w = work(true);
      expect((await leaveWith("save", w, false)).left).toBe(true);
      expect([w.save.mock.calls.length, w.discard.mock.calls.length]).toEqual([1, 0]);
      expect(leaveGuardActive()).toBe(false);
    });

    it("a save that is refused keeps the person on the page, still held", async () => {
      const w = work(false);
      expect((await leaveWith("save", w, false)).left).toBe(false);
      expect(leaveGuardActive()).toBe(true);
    });

    it("left without saving: let go of, never saved", async () => {
      const w = work(true);
      expect((await leaveWith("discard", w, true)).left).toBe(true);
      expect([w.save.mock.calls.length, w.discard.mock.calls.length]).toEqual([0, 1]);
    });

    it("staying does neither", async () => {
      const w = work(true);
      expect((await leaveWith("stay", w, false)).left).toBe(false);
      expect([w.save.mock.calls.length, w.discard.mock.calls.length]).toEqual([0, 0]);
    });
  });
});

describe("shouldBlockUnload", () => {
  it("blocks while held, not after an announced reload", () => {
    expect(shouldBlockUnload()).toBe(false);
    holdLeaveGuard([], null);
    expect(shouldBlockUnload()).toBe(true);
    allowNextUnload();
    expect(shouldBlockUnload()).toBe(false);
  });
});
