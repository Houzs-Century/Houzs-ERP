import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/types";

const PAGE = "https://houzs-erp-staging.pages.dev";

let turnedOn: boolean;
beforeEach(() => {
  turnedOn = true;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const asked = new URL(input instanceof Request ? input.url : String(input));
    if (asked.host !== "supabase.test" || asked.pathname !== "/rest/v1/app_config") throw new Error(`unexpected request to ${asked.href}`);
    return Response.json(turnedOn ? [{ key: "scm.postage_by_spx", value: '{"on":true,"by":"Mei"}', updated_at: "2026-12-31T01:00:00.000Z" }] : []);
  });
});
afterEach(() => vi.unstubAllGlobals());

async function call(path: string, init: RequestInit = {}, tms?: (req: Request) => Response | Promise<Response>) {
  const ctx = createExecutionContext();
  const bindings = { ...env, SUPABASE_URL: "https://supabase.test", SUPABASE_SERVICE_ROLE_KEY: "test", TMS_API: tms && { fetch: async (req: Request) => tms(req) } } as unknown as Env;
  const res = await worker.fetch(new Request(`https://erp.test${path}`, init), bindings, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("/api/tms goes on to the TMS", () => {
  test("a courier webhook without an ERP sign-in arrives with its own headers and exact body", async () => {
    const body = '{"b": 1,  "a":"\\u00e9 é"}';
    let got: { method: string; url: string; headers: Headers; body: string } | null = null;
    const res = await call("/api/tms/webhooks/spx?x=1&y=a%20b", { method: "POST", body, headers: { "Content-Type": "application/json", "check-sign": "abc", "app-id": "7" } }, async (req) => {
      got = { method: req.method, url: req.url, headers: req.headers, body: await req.text() };
      return Response.json({ ok: true });
    });
    expect(res.status).toBe(200);
    expect(got).toMatchObject({ method: "POST", url: "https://erp.test/api/tms/webhooks/spx?x=1&y=a%20b", body });
    expect(got!.headers.get("check-sign")).toBe("abc");
    expect(got!.headers.get("app-id")).toBe("7");
  });

  test("the sign-in, company and repeat-press headers reach the TMS unchanged", async () => {
    const sent = { Authorization: "Bearer t", "X-Session-Pass": "pass", "X-Company-Id": "2", "X-Forwarded-Host": "erp.houzscentury.com", "Idempotency-Key": "k-1" };
    const seen: Record<string, string | null> = {};
    await call("/api/tms/parcels", { method: "POST", body: "{}", headers: sent }, (req) => {
      for (const name of Object.keys(sent)) seen[name] = req.headers.get(name);
      return Response.json({});
    });
    expect(seen).toEqual(sent);
  });

  test("the answer comes back as it is, a PDF included, with the ERP's CORS header", async () => {
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 255, 10]);
    const res = await call("/api/tms/parcels/labels", { method: "POST", body: "{}", headers: { Origin: PAGE } }, () =>
      new Response(pdf, { status: 201, headers: { "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="awb.pdf"', "X-Tms": "1" } }));
    expect(res.status).toBe(201);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pdf);
    expect(Object.fromEntries(["Content-Type", "Content-Disposition", "X-Tms", "Access-Control-Allow-Origin"].map((h) => [h, res.headers.get(h)]))).toEqual({
      "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="awb.pdf"', "X-Tms": "1", "Access-Control-Allow-Origin": PAGE,
    });
  });

  test("a refusal by the TMS keeps its status and words", async () => {
    const said = { error: "unauthorized", message: "Sign in again." };
    const res = await call("/api/tms/parcels", {}, () => Response.json(said, { status: 401 }));
    expect([res.status, await res.json()]).toEqual([401, said]);
  });

  test("while postage by SPX is turned off the TMS only gets what SPX sends and the settings", async () => {
    turnedOn = false;
    const tms = vi.fn(() => Response.json({}));
    const said = await Promise.all(["/api/tms/parcels", "/api/tms/webhooks/spx", "/api/tms/settings/warehouses"].map(async (path) => (await call(path, {}, tms)).status));
    expect(said).toEqual([409, 200, 200]);
    expect(tms).toHaveBeenCalledTimes(2);
  });

  test("before the TMS is connected the page says so, instead of asking to sign in again", async () => {
    const res = await call("/api/tms/health");
    expect([res.status, await res.json()]).toEqual([503, { error: "courier_not_connected", message: "Courier is not available yet, please contact IT." }]);
  });

  test("a TMS that breaks off is not reported as a refusal: the write may have gone through", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call("/api/tms/parcels", { method: "POST", body: "{}" }, () => { throw new Error("broken"); });
    expect([res.status, await res.json()]).toEqual([502, { error: "tms_no_answer" }]);
    log.mockRestore();
  });

  test.each(["/api/companies", "/api/tmsx", "/api/tms/../companies", "/api/tms/%2e%2e/companies"])("%s still needs an ERP sign-in and never reaches the TMS", async (path) => {
    const tms = vi.fn(() => Response.json({}));
    expect((await call(path, {}, tms)).status).toBe(401);
    expect(tms).not.toHaveBeenCalled();
  });
});
