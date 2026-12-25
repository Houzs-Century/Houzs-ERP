import { describe, expect, it } from "vitest";

import { onRequest } from "./_middleware";

const call = (contentType: string) =>
  onRequest({
    request: new Request("https://erp.example.test/login"),
    next: async () => new Response("x", { headers: { "content-type": contentType } }),
  });

describe("screen headers", () => {
  it("a page carries nosniff, the referrer rule and a policy that only reports", async () => {
    const res = await call("text/html; charset=utf-8");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(res.headers.get("Content-Security-Policy-Report-Only")).toContain("default-src 'self'");
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
    expect(res.headers.get("X-Frame-Options")).toBeNull();
  });

  it("files are passed through untouched", async () => {
    const res = await call("application/javascript");
    expect(res.headers.get("Referrer-Policy")).toBeNull();
  });
});
