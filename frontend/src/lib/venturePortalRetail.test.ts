import { describe, expect, it } from "vitest";
import type { VpStatus } from "./venturePortalFeed";
import { vpRetailSendNote, vpRetailState, type VpRetailRow } from "./venturePortalRetail";

const row = (over: Partial<VpRetailRow> = {}): VpRetailRow => ({
  company_id: 2,
  delivered_at: "2026-12-31T16:10:38.206Z",
  portal_result: { ok: true, products: 1717, combos: 113, fabrics: 192, promotions: 37, priced: 377 },
  last_outcome: "sent",
  last_error: null,
  ...over,
});
const status = (companies: VpRetailRow[], over: { enabled?: boolean; urlProblem?: string | null } = {}): VpStatus => ({
  feed: { enabled: over.enabled ?? true, scope: "all", configKey: "k" },
  connection: { url: "https://portal.example/api/erp/v1/sales-orders", since: "", secret: { set: true, length: 48, tail: "9f2a", setAt: null }, ready: true },
  queue: { pending: 0, sent: 0, failed: 0, skipped: 0, maxAttempts: 6, batch: 25, lastSent: null, lastError: null, oldestPending: null },
  retail: { urlProblem: over.urlProblem ?? null, companies },
  canManage: true,
});

describe("where 2990's price list stands", () => {
  it("delivered: when, and what the portal said it kept", () => {
    const s = vpRetailState(status([row()]));
    expect(s).toMatchObject({ tone: "good", detail: "1,717 products, 113 sofa sets, 192 fabrics, 37 promotions", technical: null });
    expect(s.headline).toMatch(/^Delivered 2027\/01\/01/);
  });

  it("a portal that has not said how many fabrics it kept is not given a number", () => {
    expect(vpRetailState(status([row({ portal_result: { products: 717, combos: 113 } })])).detail).toBe("717 products, 113 sofa sets");
    expect(vpRetailState(status([row({ portal_result: "ok" })])).detail).toBe("");
  });

  it("delivered with rows left out is not a plain delivery", () => {
    const s = vpRetailState(status([row({ last_error: "the portal kept 1408 of 1410 levelPrices" })]));
    expect(s).toMatchObject({ tone: "wait", headline: "Delivered, but the portal did not keep everything", technical: "the portal kept 1408 of 1410 levelPrices" });
  });

  it("not taken yet, refused and never sent each say what happens next", () => {
    const retry = vpRetailState(status([row({ last_outcome: "retry", last_error: "the portal answered 200 but did not keep fabrics" })]));
    expect(retry).toMatchObject({ tone: "wait", headline: expect.stringContaining("tried again every five minutes"), technical: "the portal answered 200 but did not keep fabrics" });
    const refused = vpRetailState(status([row({ last_outcome: "failed", last_error: "http 422", delivered_at: null })]));
    expect(refused).toMatchObject({ tone: "bad", detail: expect.stringContaining("Never delivered so far."), technical: "http 422" });
    expect(vpRetailState(status([]))).toMatchObject({ tone: "wait", headline: "Not sent yet" });
  });

  it("off, and a receiver address that is not the portal's, come before the last delivery", () => {
    expect(vpRetailState(status([row()], { enabled: false }))).toMatchObject({ tone: "off" });
    expect(vpRetailState(status([row()], { urlProblem: "vp.url is wrong" }))).toMatchObject({ tone: "bad", technical: "vp.url is wrong" });
  });
});

describe("what the button says", () => {
  const one = (action: string, note: string | null = null) => ({ companies: [{ companyId: 2, action, note }] });
  it("names the outcome, and never calls a refusal a delivery", () => {
    expect(vpRetailSendNote(one("sent")).tone).toBe("good");
    expect(vpRetailSendNote(one("sent", "the portal kept 1 of 2 fabrics"))).toEqual({ tone: "wait", text: "Delivered, but not everything was kept: the portal kept 1 of 2 fabrics" });
    expect(vpRetailSendNote(one("retry", "did not keep fabrics"))).toEqual({ tone: "wait", text: "Not taken by the portal yet: did not keep fabrics" });
    expect(vpRetailSendNote(one("failed", "http 422"))).toEqual({ tone: "bad", text: "Not sent: http 422" });
    expect(vpRetailSendNote(one("build_failed"))).toEqual({ tone: "bad", text: "Not sent: build_failed" });
  });
  it("says why nothing was sent", () => {
    expect(vpRetailSendNote({ skipped: "feed_off", companies: [] }).tone).toBe("off");
    expect(vpRetailSendNote({ skipped: "not_configured", companies: [] }).text).toMatch(/access key is still empty/);
    expect(vpRetailSendNote({ skipped: "state_read_failed", companies: [] })).toEqual({ tone: "bad", text: "Not sent: state_read_failed" });
    expect(vpRetailSendNote({ companies: [] }).text).toMatch(/2990 has to be one of the companies/);
  });
});
