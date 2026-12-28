import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequest } from "../functions/api/[[path]]";

describe("the POS API proxy", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [{ "CF-Connecting-IP": "203.0.113.9", "X-Houzs-Client-IP": "198.51.100.4" }, "203.0.113.9"],
    [{ "X-Houzs-Client-IP": "198.51.100.4" }, null],
  ])("sends the edge's visitor address, never the browser's own claim", async (headers, wanted) => {
    const seen = vi.fn(async (_req: Request) => new Response("ok"));
    vi.stubGlobal("fetch", seen);
    await onRequest({ request: new Request("https://pos.test/api/x?y=1", { headers }), env: {} });
    const sent = seen.mock.calls[0]?.[0];
    expect(sent?.headers.get("X-Houzs-Client-IP")).toBe(wanted);
    expect(sent?.url).toMatch(/\/api\/x\?y=1$/);
  });
});
