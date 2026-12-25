import { describe, expect, it } from "vitest";
import { posAiSessionRefusal } from "../middleware/auth";
import { POS_AI_READS, POS_AI_WRITES, SESSION_ORIGIN_POS_AI, mayOpenPosAiSession, posAiSessionAllows } from "./posAiSession";
import { matchRoute } from "./mcp-route-catalog";

describe("the 2990's AI Connector session", () => {
  it.each([
    ["GET", "/api/scm/mfg-sales-orders/mine"],
    ["GET", "/api/scm/pos-pools/mfg-catalog"],
    ["GET", "/api/pos/sales-stats"],
    ["GET", "/api/it-support/tickets/IT-1"],
    ["POST", "/api/scm/mfg-sales-orders"],
    ["PATCH", "/api/scm/mfg-sales-orders/2990-SO-2612-001"],
    ["POST", "/api/scm/mfg-sales-orders/2990-SO-2612-001/items/7f/tbc-swap-sofa"],
    ["PATCH", "/api/scm/fabric-tracking/pos-sofa-tier"],
    ["DELETE", "/api/scm/pos-pools/sofa-combos/9"],
    ["PUT", "/api/scm/state-warehouse-mappings/Pulau%20Pinang"],
  ])("opens %s %s, as the 2990's POS does", (method, path) => expect(posAiSessionAllows(method, path)).toBe(true));

  it.each([
    ["POST", "/api/pos/exchange-web-session"],
    ["POST", "/api/pos/connector-login"],
    ["POST", "/api/pos/set-pin"],
    ["GET", "/api/pos/admin-pin-status/3"],
    ["GET", "/api/users"],
    ["GET", "/api/mail-center/threads"],
    ["GET", "/api/hr/payroll"],
    ["GET", "/api/scm/accounting/journal-entries"],
    ["GET", "/api/scm/staffing"],
    ["GET", "/api/scm/inventory/adjustments"],
    ["DELETE", "/api/scm/mfg-sales-orders/2990-SO-2612-001"],
    ["PATCH", "/api/scm/mfg-sales-orders/2990-SO-2612-001/status"],
    ["DELETE", "/api/scm/mfg-sales-orders/2990-SO-2612-001/payments/4"],
    ["POST", "/api/scm/mfg-sales-orders/2990-SO-2612-001/money/refund"],
    ["POST", "/api/scm/mfg-products/merge/apply"],
    ["POST", "/api/scm/mfg-products/batch-import"],
    ["POST", "/api/scm/special-addons/save"],
    ["DELETE", "/api/scm/product-models/12"],
  ])("keeps %s %s shut", (method, path) => expect(posAiSessionAllows(method, path)).toBe(false));

  it("names only writes the ERP has", () => {
    const gone = POS_AI_WRITES.filter((w) => {
      const [method, path] = w.split(" ");
      return !matchRoute(method, path.replace(/:[A-Za-z]+/g, "x1"));
    });
    expect(gone).toEqual([]);
  });

  it("names every read as an /api path with no trailing slash", () => {
    for (const p of POS_AI_READS) expect(p).toMatch(/^\/api\/[a-z/-]+[a-z]$/);
  });

  it("refuses by path for this session, and never touches another kind", () => {
    expect(posAiSessionRefusal({ session_origin: SESSION_ORIGIN_POS_AI }, "GET", "/api/users")).toMatchObject({ status: 403, body: { code: "pos_ai_session_scope" } });
    expect(posAiSessionRefusal({ session_origin: SESSION_ORIGIN_POS_AI }, "GET", "/api/scm/quotes")).toBeNull();
    expect(posAiSessionRefusal({ session_origin: null }, "GET", "/api/users")).toBeNull();
    expect(posAiSessionRefusal({ session_origin: "pos" }, "DELETE", "/api/scm/mfg-sales-orders/1")).toBeNull();
  });

  it("is given only to a member signed in as themselves, by email or PIN", () => {
    const me = { id: 7, impersonator: null };
    expect(mayOpenPosAiSession(me, undefined)).toBe(true);
    expect(mayOpenPosAiSession(me, "pos")).toBe(true);
    for (const origin of ["pos_ai", "mcp", "field", "password_change"]) expect(mayOpenPosAiSession(me, origin), origin).toBe(false);
    expect(mayOpenPosAiSession({ id: 7, impersonator: { id: 1, email: null, name: "Boss" } }, undefined)).toBe(false);
    expect(mayOpenPosAiSession({ id: 0, impersonator: null }, undefined)).toBe(false);
  });
});
