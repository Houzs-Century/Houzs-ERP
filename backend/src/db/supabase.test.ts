import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { getSupabaseService } from "./supabase";

const ENV = { SUPABASE_URL: "https://test.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test" } as Env;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockRejectedValueOnce(new TypeError("Network connection lost."));
  fetchMock.mockImplementation(async () => Response.json([]));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("never sends a save again after a lost connection", async () => {
  const save = getSupabaseService(ENV).from("payments").insert({ amount: 1 }).then((answer) => answer);
  await vi.runAllTimersAsync();
  expect((await save).error).not.toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("asks a read again after a lost connection", async () => {
  const read = getSupabaseService(ENV).from("payments").select("id").then((answer) => answer);
  await vi.runAllTimersAsync();
  expect((await read).error).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
