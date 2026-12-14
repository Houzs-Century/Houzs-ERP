import { afterEach, describe, expect, it, vi } from "vitest";

import { onRequest } from "./[[path]]";

function forwarded(headers: Record<string, string>): Promise<Request> {
  const seen = vi.fn(async (_req: Request) => new Response("ok"));
  vi.stubGlobal("fetch", seen);
  const request = new Request("https://erp.houzscentury.com/api/public/region-calendar/abc", { headers });
  return onRequest({ request, env: {} }).then(() => seen.mock.calls[0][0]);
}

describe("same-origin API proxy", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("tells the Worker which visitor the request came from", async () => {
    const fwd = await forwarded({ "CF-Connecting-IP": "203.0.113.9" });
    expect(fwd.url).toBe("https://autocount-sync-api.houzs-erp.workers.dev/api/public/region-calendar/abc");
    expect(fwd.headers.get("X-Houzs-Client-IP")).toBe("203.0.113.9");
    expect(fwd.headers.get("X-Forwarded-Host")).toBe("erp.houzscentury.com");
  });

  it("overwrites a visitor address the browser tried to send itself", async () => {
    const fwd = await forwarded({ "CF-Connecting-IP": "203.0.113.9", "X-Houzs-Client-IP": "198.51.100.4" });
    expect(fwd.headers.get("X-Houzs-Client-IP")).toBe("203.0.113.9");
  });

  it("forwards no visitor address when the edge gave none", async () => {
    const fwd = await forwarded({ "X-Houzs-Client-IP": "198.51.100.4" });
    expect(fwd.headers.get("X-Houzs-Client-IP")).toBeNull();
  });
});
