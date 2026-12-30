import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Side = typeof import("./sideRequests");
let side: Side;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  side = await import("./sideRequests");
});
afterEach(() => { vi.useRealTimers(); });

const asked = () => {
  const ask = vi.fn(async () => "answer");
  return { ask, answer: side.afterTheScreen(ask) };
};

describe("side requests wait for the first screen", () => {
  it("asks at once when nothing holds them", async () => {
    const { ask, answer } = asked();
    expect(ask).toHaveBeenCalledTimes(1);
    await expect(answer).resolves.toBe("answer");
  });

  it("waits for the screen's requests, and for those they lead to", async () => {
    side.holdSideRequests();
    const code = side.countForTheScreen();
    const { ask, answer } = asked();
    await vi.advanceTimersByTimeAsync(1000);
    code();
    await vi.advanceTimersByTimeAsync(100);
    const orders = side.countForTheScreen();
    await vi.advanceTimersByTimeAsync(1500);
    expect(ask).not.toHaveBeenCalled();
    orders();
    orders();
    await vi.advanceTimersByTimeAsync(399);
    expect(ask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ask).toHaveBeenCalledTimes(1);
    await expect(answer).resolves.toBe("answer");
  });

  it("never waits longer than five seconds, however slow the screen is", async () => {
    side.holdSideRequests();
    side.countForTheScreen();
    const { ask } = asked();
    await vi.advanceTimersByTimeAsync(4999);
    expect(ask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("says a request is beside the screen only while it is being started", async () => {
    const seen: boolean[] = [];
    side.holdSideRequests();
    const answer = side.afterTheScreen(() => { seen.push(side.isSideRequest()); return Promise.resolve("bell"); });
    expect(side.isSideRequest()).toBe(false);
    await vi.advanceTimersByTimeAsync(400);
    await expect(answer).resolves.toBe("bell");
    expect(seen).toEqual([true]);
    expect(side.isSideRequest()).toBe(false);
    await expect(side.afterTheScreen(() => { throw new Error("broken"); })).rejects.toThrow("broken");
    expect(side.isSideRequest()).toBe(false);
  });

  it("asks at once after the first screen, and passes a failure on", async () => {
    side.holdSideRequests();
    asked();
    await vi.advanceTimersByTimeAsync(400);
    side.countForTheScreen();
    expect(asked().ask).toHaveBeenCalledTimes(1);
    await expect(side.afterTheScreen(async () => { throw new Error("refused"); })).rejects.toThrow("refused");
  });
});
