import { describe, expect, test } from "vitest";
import { Hono } from "hono";
import { servedFiles } from "../src/middleware/servedFiles";
import { isScriptType } from "../src/lib/served-file";
import { app } from "../src/index";

function serve(type: string, extra: Record<string, string> = {}, generated = false) {
  const h = new Hono();
  h.use("*", servedFiles as never);
  h.get("/f", (c) => {
    if (generated) c.set("generatedPage" as never, true as never);
    return new Response("<svg onload='x()'/>", { headers: { "Content-Type": type, ...extra } });
  });
  return h.request("/f");
}

describe("a file a browser could run as a page is answered as a download", () => {
  test.each(["text/html; charset=utf-8", "image/svg+xml", "application/xhtml+xml", "application/xml", "TEXT/XML"])("%s", async (type) => {
    const res = await serve(type, { "Content-Disposition": 'inline; filename="plan.svg"' });
    expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="plan.svg"');
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(await res.text()).toBe("<svg onload='x()'/>");
  });

  test.each(["image/jpeg", "image/heic", "application/pdf", "video/mp4", "text/plain", "application/json", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"])("%s opens as before", async (type) => {
    const res = await serve(type);
    expect(res.headers.get("Content-Type")).toBe(type);
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
  });

  test("a printout the Worker builds itself stays a page", async () => {
    const res = await serve("text/html; charset=utf-8", {}, true);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  });

  test("the whole app runs the rule", () => {
    expect(app.routes.some((r) => r.handler === (servedFiles as unknown))).toBe(true);
    expect(isScriptType(null)).toBe(false);
  });
});
