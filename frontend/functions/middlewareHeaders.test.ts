import { describe, expect, it } from "vitest";

import { onRequest } from "./_middleware";

const call = (contentType: string) =>
  onRequest({
    request: new Request("https://erp.houzscentury.com/login"),
    next: async () =>
      new Response("<!doctype html>", {
        status: 200,
        headers: { "content-type": contentType, "access-control-allow-origin": "*" },
      }),
  });

describe("security audit ERP-25: SPA document headers", () => {
  it("an HTML document cannot be framed and is HSTS", async () => {
    const res = await call("text/html; charset=utf-8");
    const csp = res.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Strict-Transport-Security")).toMatch(/^max-age=31536000/);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(res.headers.get("Content-Security-Policy-Report-Only")).toContain("script-src 'self'");
  });

  it("assets are passed through untouched", async () => {
    const res = await call("application/javascript");
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });
});
