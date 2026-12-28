import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";

const points: Array<{ indexes: string[]; blobs: string[]; doubles: number[] }> = [];
const env = {
  SUPABASE_URL: "https://db.supabase.example",
  ERP_METRICS: { writeDataPoint: (p: (typeof points)[number]) => points.push(p) },
} as unknown as Env;

async function watched(send: typeof fetch, bindings: Env = env) {
  vi.resetModules();
  vi.stubGlobal("fetch", send);
  const mod = await import("./outside-calls");
  mod.watchOutsideCalls(bindings);
  return mod;
}

beforeEach(() => {
  points.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe("watchOutsideCalls", () => {
  it("writes host, outcome and request id, never the path or query, and hands the answer back", async () => {
    const answer = new Response("x", { status: 503 });
    const send = vi.fn(async () => answer);
    const { inOutsideCallContext } = await watched(send as unknown as typeof fetch);
    const init = { method: "POST" };
    const res = await inOutsideCallContext({ requestId: "req-1", ownHost: "erp.example" }, () =>
      fetch("https://api.resend.example/emails/secret-token?apiKey=abc", init),
    );
    expect(res).toBe(answer);
    expect(send).toHaveBeenCalledWith("https://api.resend.example/emails/secret-token?apiKey=abc", init);
    expect(points).toEqual([{ indexes: ["egress"], blobs: ["api.resend.example", "5xx", "req-1"], doubles: [expect.any(Number)] }]);
  });

  it("leaves out the database and the system's own address", async () => {
    const { inOutsideCallContext } = await watched(vi.fn(async () => new Response()) as unknown as typeof fetch);
    await fetch(new URL("https://db.supabase.example/rest/v1/x"));
    await inOutsideCallContext({ requestId: "r", ownHost: "erp.example" }, () => fetch(new Request("https://erp.example/a")));
    expect(points).toEqual([]);
  });

  it("records a timeout and a network error, and rethrows the same error", async () => {
    const slow = new DOMException("late", "TimeoutError");
    const down = new TypeError("no route");
    const send = vi.fn().mockRejectedValueOnce(slow).mockRejectedValueOnce(down);
    await watched(send as unknown as typeof fetch);
    await expect(fetch("https://autocount.example/a")).rejects.toBe(slow);
    await expect(fetch("https://autocount.example/b")).rejects.toBe(down);
    expect(points.map((p) => p.blobs)).toEqual([["autocount.example", "timeout", ""], ["autocount.example", "error", ""]]);
  });

  it("changes nothing without the binding or when writing throws", async () => {
    const answer = new Response("ok");
    await watched(vi.fn(async () => answer) as unknown as typeof fetch, {} as Env);
    await expect(fetch("https://hub.example/x")).resolves.toBe(answer);
    const broken = { ERP_METRICS: { writeDataPoint: () => { throw new Error("full"); } } } as unknown as Env;
    await watched(vi.fn(async () => answer) as unknown as typeof fetch, broken);
    await expect(fetch("https://hub.example/x")).resolves.toBe(answer);
  });

  it("wraps once however often an entry point asks", async () => {
    const { watchOutsideCalls } = await watched(vi.fn(async () => new Response()) as unknown as typeof fetch);
    watchOutsideCalls(env);
    watchOutsideCalls(env);
    await fetch("https://hub.example/x");
    expect(points).toHaveLength(1);
  });
});
