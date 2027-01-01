import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { watchItHub } from "./itHubWatch";

const ENV = { IT_HUB_URL: "https://hub.example", IT_HUB_AI_USAGE_COMPANY: "houzs", IT_HUB_API_KEY_HOUZS: "k" } as unknown as Env;
const answers = (res: () => Response) => {
  const ask = vi.fn(async (_url: string, _init: RequestInit) => res());
  vi.stubGlobal("fetch", ask);
  return ask;
};
afterEach(() => vi.unstubAllGlobals());

describe("watchItHub", () => {
  it("asks without a key, and nothing at all when the hub is not set up", async () => {
    const ask = answers(() => Response.json({ ok: true }));
    await expect(watchItHub({} as Env)).resolves.toEqual({ asked: false });
    await expect(watchItHub(ENV)).resolves.toEqual({ asked: true });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]![0]).toBe("https://hub.example/api/health/alarms");
    expect(ask.mock.calls[0]![1].headers).toBeUndefined();
  });

  it("says in plain words what is wrong", async () => {
    answers(() => Response.json({ ok: false, checks_running: false, alarms_sent: true }, { status: 503 }));
    await expect(watchItHub(ENV)).rejects.toThrow("its 5-minute checks of the systems have stopped");
    answers(() => new Response("bad gateway", { status: 502 }));
    await expect(watchItHub(ENV)).rejects.toThrow("it answered with error 502");
    vi.stubGlobal("fetch", async () => { throw new TypeError("network"); });
    await expect(watchItHub(ENV)).rejects.toThrow("does not answer");
  });
});
