import { describe, expect, it, vi } from "vitest";
import type { Env } from "../types";

vi.mock("../db/supabase", () => ({ isSupabaseConfigured: () => false, getSupabaseService: () => ({}) }));
const { insideCard, insideRows, readInside } = await import("./healthInside");

const up = { bound: true, ok: true, latency_ms: 12 };
const down = { bound: true, ok: false, latency_ms: 5000 };
const inside = { storage: up, cache: up, supplyChain: up, signedSessions: true };

describe("inside connections", () => {
  it("asks a second time before it calls a connection down", async () => {
    const get = vi.fn().mockRejectedValueOnce(new Error("blip")).mockResolvedValue(null);
    const head = vi.fn().mockRejectedValue(new Error("down"));
    const read = await readInside({ SESSION_CACHE: { get }, SO_ITEM_PHOTOS: { head } } as unknown as Env);
    expect(read.cache.ok).toBe(true);
    expect(read.storage).toMatchObject({ bound: true, ok: false });
    expect(head).toHaveBeenCalledTimes(2);
    expect(read.supplyChain.bound).toBe(false);
  });

  it("is red when the supply-chain data is down, amber for the quick memory", () => {
    expect(insideCard(inside).status).toBe("ok");
    expect(insideCard({ ...inside, cache: down }).status).toBe("warning");
    expect(insideCard({ ...inside, cache: down, supplyChain: down })).toMatchObject({ status: "critical", detail: expect.stringContaining("KV") });
  });

  it("lists each connection, and not read is not measured", () => {
    expect(insideRows({ ...inside, storage: down, signedSessions: false }).map((r) => r.status)).toEqual(["ok", "ok", "critical", "warning"]);
    expect(new Set(insideRows(null).map((r) => r.status))).toEqual(new Set(["not_measured"]));
  });
});
