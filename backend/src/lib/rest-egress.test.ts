import { afterEach, describe, expect, it, vi } from "vitest";
import { callerPath, countRestBytes, restTarget, withEgressCaller } from "./rest-egress";

const LOG_DAY = new Date("2026-12-05T10:00:00Z");
const OTHER_DAY = new Date("2026-12-06T00:00:01Z");

function captureLogs() {
  return vi.spyOn(console, "log").mockImplementation(() => undefined);
}

describe("rest-egress", () => {
  afterEach(() => vi.restoreAllMocks());

  it("names the table or rpc a PostgREST url reads", () => {
    expect(restTarget("https://x.supabase.co/rest/v1/mfg_sales_orders?select=id")).toBe("mfg_sales_orders");
    expect(restTarget("https://x.supabase.co/rest/v1/rpc/vp_build_payloads")).toBe("rpc/vp_build_payloads");
  });

  it("folds ids out of an API path", () => {
    expect(callerPath("GET", "/api/scm/mfg-sales-orders/SO-2401-0007/lines")).toBe("GET /api/scm/mfg-sales-orders/:id/lines");
  });

  it("passes the body through unchanged and logs its bytes against the nested caller", async () => {
    const log = captureLogs();
    const body = JSON.stringify([{ doc_no: "SO-1", note: "é".repeat(50) }]);
    const text = await withEgressCaller("cron:mcp-alerts", () =>
      withEgressCaller("GET /api/scm/mfg-purchase-orders", async () => {
        const res = countRestBytes(
          new Response(body, { status: 200, headers: { "content-range": "0-0/*" } }),
          "https://x.supabase.co/rest/v1/purchase_orders?select=*",
          "GET",
          LOG_DAY,
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("content-range")).toBe("0-0/*");
        return res.text();
      }),
    );
    expect(text).toBe(body);
    expect(log).toHaveBeenCalledWith({
      msg: "rest-bytes",
      table: "purchase_orders",
      caller: "cron:mcp-alerts>GET /api/scm/mfg-purchase-orders",
      method: "GET",
      bytes: new TextEncoder().encode(body).byteLength,
    });
  });

  it("logs a small response on the log day, so the day's total is exact", async () => {
    const log = captureLogs();
    await countRestBytes(new Response("[]"), "https://x.supabase.co/rest/v1/t", "GET", LOG_DAY).text();
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ table: "t", bytes: 2 }));
  });

  it("logs nothing on any other day", async () => {
    const log = captureLogs();
    const res = countRestBytes(new Response("[1]"), "https://x.supabase.co/rest/v1/t", "GET", OTHER_DAY);
    expect(await res.text()).toBe("[1]");
    expect(log).not.toHaveBeenCalled();
  });
});
