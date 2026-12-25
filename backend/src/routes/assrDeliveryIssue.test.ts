import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({
  draft: vi.fn(), photoKey: vi.fn(), createForReport: vi.fn(), createPlain: vi.fn(), customerMessage: vi.fn(),
}));
vi.mock("../db/supabase", async (orig) => ({ ...(await orig<Record<string, unknown>>()), getSupabaseService: () => ({}) }));
vi.mock("../scm/lib/delivery-issue", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  deliveryIssueCaseDraft: (...a: unknown[]) => h.draft(...a),
  deliveryIssuePhotoKey: (...a: unknown[]) => h.photoKey(...a),
  createCaseForDeliveryIssue: (...a: unknown[]) => h.createForReport(...a),
}));
vi.mock("../services/assr", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  createAssrCase: (...a: unknown[]) => h.createPlain(...a),
}));
vi.mock("../services/assrConnectAck", () => ({ sendServiceCaseReceivedAck: (...a: unknown[]) => h.customerMessage(...a) }));

import assrApp from "./assr";
import { MCP_SESSION_ORIGIN } from "../services/audit-session";

const REPORT = "11111111-1111-1111-1111-111111111111";
const FORM = {
  delivery_issue_id: REPORT, doc_no: "HC-SO-000200", complaint_issue: "Table top scratched", issue_category: "Handling",
  items: [{ item_code: "TABLE-TOP", qty: 1 }], ref_no: " REF-1 ",
};

function call(path: string, opts: { body?: unknown; perms?: string[]; companies?: number[]; openOnSameItem?: unknown[]; photo?: unknown; origin?: string; saved?: unknown } = {}) {
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use("*", async (c, next) => {
    c.set("user", { id: 7, permissions_set: new Set(opts.perms ?? ["service_cases.create"]) });
    c.set("userId", 7);
    c.set("allowedCompanyIds", opts.companies ?? [1]);
    c.set("companyId", 1);
    c.set("sessionOrigin", opts.origin);
    await next();
  });
  app.route("/", assrApp);
  const env = {
    DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: opts.openOnSameItem ?? [] }), first: async () => opts.saved ?? null }) }) },
    POD_BUCKET: { get: async () => opts.photo ?? null },
  };
  return app.request(path, opts.body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(opts.body),
  }, env);
}

beforeEach(() => { vi.clearAllMocks(); });

describe("a service case opened from a delivery report", () => {
  test("the report alone opens nothing, and says to check the form", async () => {
    const res = await call("/", { body: { delivery_issue_id: REPORT } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; reason: string };
    expect(body.error).toBe("case_form_required");
    expect(body.reason).toContain("check the form");
    expect(h.createForReport).not.toHaveBeenCalled();
    expect(h.createPlain).not.toHaveBeenCalled();
  });

  test("the checked form opens it for that report, and the customer is not messaged", async () => {
    h.createForReport.mockResolvedValue({ ok: true, caseId: 77, assrNo: "ASSR/2611-001", issue: { id: REPORT } });
    const res = await call("/", { body: FORM });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 77, assr_no: "ASSR/2611-001", issue: { id: REPORT } });
    const [, , reportId, form, actor] = h.createForReport.mock.calls[0]!;
    expect(reportId).toBe(REPORT);
    expect(form).toMatchObject({ doc_no: "HC-SO-000200", complaint_issue: "Table top scratched", issue_category: "Handling", items: [{ item_code: "TABLE-TOP", qty: 1 }], ref_no: "REF-1" });
    expect(actor).toBe(7);
    expect(h.createPlain).not.toHaveBeenCalled();
    expect(h.customerMessage).not.toHaveBeenCalled();
  });

  test("an item already on an open case of that order is refused, as on any new case", async () => {
    const res = await call("/", { body: FORM, openOnSameItem: [{ id: 5, doc_no: "HC-SO-000200", stage: "pending_review", customer_name: null, created_at: null, item_code: "TABLE-TOP" }] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("duplicate_open_case");
    expect(h.createForReport).not.toHaveBeenCalled();
  });

  test("a refusal keeps its reason", async () => {
    h.createForReport.mockResolvedValue({ ok: false, status: 409, error: "already_linked", reason: "A service case (ASSR/2611-009) was already opened for this report." });
    const res = await call("/", { body: FORM });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already_linked", reason: "A service case (ASSR/2611-009) was already opened for this report." });
  });
});

describe("the form a report fills", () => {
  test("gives the draft, and 404 for what is not a report id", async () => {
    h.draft.mockResolvedValue({ ok: true, draft: { id: REPORT, reported_on: "HC-DO-000100" } });
    const res = await call(`/delivery-issue/${REPORT}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ draft: { id: REPORT, reported_on: "HC-DO-000100" } });
    expect((await call("/delivery-issue/nope")).status).toBe(404);
    expect(h.draft).toHaveBeenCalledTimes(1);
  });

  test("shows the report's photo from storage before any case exists", async () => {
    h.photoKey.mockResolvedValue({ ok: true, key: "slips/p1" });
    const ok = await call(`/delivery-issue/${REPORT}/photo/1`, { photo: { body: "img", httpMetadata: { contentType: "image/png" } } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/png");
    expect(h.photoKey.mock.calls[0]![3]).toBe(1);
    expect((await call(`/delivery-issue/${REPORT}/photo/1`)).status).toBe(404);
  });

  test("only someone who may open cases reads either", async () => {
    for (const path of [`/delivery-issue/${REPORT}`, `/delivery-issue/${REPORT}/photo/0`]) {
      expect((await call(path, { perms: [], companies: [] })).status).toBe(403);
    }
    expect(h.draft).not.toHaveBeenCalled();
    expect(h.photoKey).not.toHaveBeenCalled();
  });
});

describe("the customer's 'request received' WhatsApp", () => {
  const plain = { ...FORM, delivery_issue_id: undefined };
  const saved = { doc_no: "HC-SO-000200", customer_name: "ZZTEST", phone: "0100000000", company_id: 1 };
  test("goes out for a case staff open, and never for one the AI opened, which is what its card says", async () => {
    h.createPlain.mockResolvedValue({ id: 78, assr_no: "ASSR/2611-002" });
    expect((await call("/", { body: plain, saved })).status).toBe(201);
    expect(h.customerMessage).toHaveBeenCalledTimes(1);
    expect((await call("/", { body: plain, saved, origin: MCP_SESSION_ORIGIN })).status).toBe(201);
    expect(h.customerMessage).toHaveBeenCalledTimes(1);
  });
});
