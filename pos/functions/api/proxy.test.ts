import { afterEach, describe, expect, it, vi } from "vitest";

import { onRequest } from "./[[path]]";

function forwarded(headers: Record<string, string>): Promise<Request> {
  const seen = vi.fn(async (_req: Request) => new Response("ok"));
  vi.stubGlobal("fetch", seen);
  const request = new Request("https://pos.example.test/api/pos/ping", { headers });
  return onRequest({ request, env: {} }).then(() => seen.mock.calls[0]![0] as Request);
}

describe("security audit ERP-28: POS proxy sets the forwarded headers itself", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("overwrites a visitor address and host the browser tried to send", async () => {
    const fwd = await forwarded({ "CF-Connecting-IP": "203.0.113.9", "X-Houzs-Client-IP": "198.51.100.4", "X-Forwarded-Host": "erp.houzscentury.com" });
    expect(fwd.url).toBe("https://autocount-sync-api.houzs-erp.workers.dev/api/pos/ping");
    expect(fwd.headers.get("X-Houzs-Client-IP")).toBe("203.0.113.9");
    expect(fwd.headers.get("X-Forwarded-Host")).toBe("pos.example.test");
  });

  it("forwards no visitor address when the edge gave none", async () => {
    const fwd = await forwarded({ "X-Houzs-Client-IP": "198.51.100.4" });
    expect(fwd.headers.get("X-Houzs-Client-IP")).toBeNull();
  });
});
