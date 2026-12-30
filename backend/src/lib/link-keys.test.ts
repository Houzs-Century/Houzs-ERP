import { describe, expect, it } from "vitest";
import { hideLinkKeys } from "./link-keys";

const KEY = "zzKEYzzKEYzzKEYzzKEYzzKEY";

describe("a link's secret part is taken out of text kept in a log", () => {
  it.each([
    [`/invite/${KEY}`, "/invite/:token"],
    [`/reset/${KEY}`, "/reset/:token"],
    [`/survey/${KEY}`, "/survey/:token"],
    [`/book/${KEY}/cancel`, "/book/:token/cancel"],
    [`/portal/case/${KEY}`, "/portal/case/:token"],
    [`/portal/case/ASSR-2612-0001/${KEY}`, "/portal/case/ASSR-2612-0001/:token"],
    [`/portal/supplier/${KEY}`, "/portal/supplier/:token"],
    [`/portal/order/${KEY}`, "/portal/order/:token"],
    [`GET /api/public/track-order/${KEY} failed`, "GET /api/public/track-order/:token failed"],
    [`/d/${KEY}`, "/d/:token"],
    [`/c/${KEY}`, "/c/:token"],
    [`/b/${KEY}`, "/b/:token"],
    [`/t/${KEY}`, "/t/:token"],
    [`GET /api/auth/reset/${KEY} failed`, "GET /api/auth/reset/:token failed"],
    [`https://erp.test/3pl/setup#t=${KEY}`, "https://erp.test/3pl/setup#t=:token"],
    [`https://erp.test/x?a=1&token=${KEY}`, "https://erp.test/x?a=1&token=:token"],
  ])("%s", (text, kept) => expect(hideLinkKeys(text)).toBe(kept));

  it.each(["/scm/sales-orders/SO-2612-0001", "/d/scan", "/team?tab=members", "at SalesList (index-abc.js:1:2)", "/scm/reports/delivery-by-customer-and-region"])(
    "leaves %s alone", (text) => expect(hideLinkKeys(text)).toBe(text));
});
