import { describe, it, expect } from "vitest";
import type { AuthUser } from "./auth";
import type { AuditInput } from "./audit";
import type { DocRead } from "./mcp-get-document";
import type { ModuleSwitches, PendingAction } from "./mcp-store";
import { ambiguousIn, DELETE_WORDS, matchRoute, routeWritable, WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";
import { bodyRefusal, changeLines, confirmRouteAction, droppedRows, proposeRouteChange, show, staleFingerprint, tierFor, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import { ACTION_ALLOWLIST } from "./mcp-inner";

const routeOf = (method: string, path: string): CatalogRoute => {
  const r = WRITE_CATALOG.find((x) => x.method === method && x.path === path);
  if (!r) throw new Error(`${method} ${path} is not in the catalog`);
  return r;
};
const tierOf = (method: string, path: string): string => routeOf(method, path).tier;

function staff(perms: string[]): AuthUser {
  return { id: 9, email: "staff@houzs.test", name: "Staff", status: "active", permissions: perms, permissions_set: new Set(perms), page_access: {}, scm_l2_configured: false } as unknown as AuthUser;
}

const ALL_ON: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }]));

function deps(audits: AuditInput[], rows: PendingAction[] = []): RouteWriteDeps {
  return {
    user: staff(["*"]),
    read: async (): Promise<DocRead> => ({ ok: true, status: 200, value: { id: 1 } }),
    switches: async () => ({ master: true, modules: ALL_ON }),
    createPending: async (payload, summary) => {
      rows.push({ id: `mcpx_${rows.length + 1}`, kind: "route", payload, summary });
      return `mcpx_${rows.length}`;
    },
    finish: async () => undefined,
    write: async () => ({ status: 200, body: { ok: true } }),
    audit: async (e) => {
      audits.push(e);
    },
    now: () => 1_000_000,
    approvalsUrl: () => "https://erp.example.com/ai-connector?approvals=1",
  };
}

describe("independent review of #6516 (2026-12-15)", () => {
  it("1. integration URL, scope, secret and every manual push or sync are never; companies is a company key", () => {
    for (const [m, p] of [
      ["PUT", "/api/scm/venture-portal-feed/connection"],
      ["PUT", "/api/scm/venture-portal-feed/scope"],
      ["POST", "/api/scm/venture-portal-feed/drain"],
      ["POST", "/api/scm/venture-portal-feed/queue-undelivered"],
      ["POST", "/api/scm/venture-portal-feed/secret/generate"],
      ["PUT", "/api/scm/venture-portal-feed/secret"],
      ["POST", "/api/scm/autocount-outbox/:id/send-now"],
      ["POST", "/api/sales/entries/:id/push"],
      ["POST", "/api/scm/delivery-messages/sync"],
      ["POST", "/api/admin/health/autocount/so-pull"],
      ["POST", "/api/brand-share/:id/share-link"],
    ] as const) expect(`${m} ${p} ${tierOf(m, p)}`).toBe(`${m} ${p} never`);
    expect(routeWritable("PUT", "/api/scm/venture-portal-feed/connection")).toBe(false);
    const open = WRITE_CATALOG.filter((r) => r.tier !== "never" && /\/(venture-portal-feed|autocount-outbox)\/|\/(push|sync|resync|secret|connection|drain)(\/|$)/.test(r.path));
    expect(open.map((r) => `${r.method} ${r.path}`)).toEqual([]);
    expect(bodyRefusal(routeOf("PATCH", "/api/scm/mfg-sales-orders/:docNo"), { note: "x", companies: [1, 2] })).toMatch(/companies cannot be set/);
  });

  it("2. the generic route cannot send mail or add a note: only the named kinds, with their own rules and switch", () => {
    for (const [m, p] of [
      ["POST", "/api/mail-center/threads/:id/reply"],
      ["POST", "/api/mail-center/compose"],
      ["POST", "/api/assr/:id/notes"],
    ] as const) expect(tierOf(m, p)).toBe("never");
    expect(routeWritable("POST", "/api/mail-center/threads/t1/reply")).toBe(false);
    expect(routeWritable("POST", "/api/mail-center/compose")).toBe(false);
    expect(routeWritable("POST", "/api/assr/42/notes")).toBe(false);
    expect(ACTION_ALLOWLIST.map((a) => a.kind)).toEqual(expect.arrayContaining(["email", "mail_reply", "note"]));
    const sends = WRITE_CATALOG.filter((r) => r.tier !== "never" && (r.body ?? []).some((k) => /^(bcc|cc|fromAddress|from_address)$/i.test(k)));
    expect(sends.map((r) => `${r.method} ${r.path}`)).toEqual([]);
  });

  it("4. trash, archive-as-remove and hide are deletes: never, and refused as body values", () => {
    for (const p of ["/api/assr/attachments/:attId/archive", "/api/assr/activity/:actId/archive", "/api/projects/attachments/:attId/archive", "/api/assr/:id/logistics/:logId/archive"]) {
      expect(routeOf("POST", p)).toMatchObject({ tier: "never", reason: "delete is never offered through the AI connector" });
    }
    for (const p of ["/api/assr/:id/archive", "/api/assr/bulk/archive", "/api/projects/:id/archive"]) expect(routeOf("POST", p)).toMatchObject({ tier: "never", reason: "delete is never offered through the AI connector" });
    for (const p of ["/api/assr/:id/unarchive", "/api/assr/bulk/unarchive", "/api/projects/:id/unarchive"]) expect(tierOf("POST", p)).toBe("high");
    expect(routeWritable("POST", "/api/assr/42/archive")).toBe(false);
    expect(routeOf("POST", "/api/scm/sofa-combos/retire").tier).toBe("never");
    expect(routeOf("PUT", "/api/scm/accounting/daily-bank/receipts/day").tier).toBe("never");
    const hides = WRITE_CATALOG.filter((r) => r.tier !== "never" && /\/(archive|hide|hidden|trash|retire)(\/|$)/.test(r.path));
    expect(hides.map((r) => `${r.method} ${r.path}`)).toEqual([]);
    const thread = routeOf("PATCH", "/api/mail-center/threads/:id");
    expect(bodyRefusal(thread, { trashed: true })).toMatch(/delete is never offered/);
    expect(bodyRefusal(thread, { trashed: "true" })).toMatch(/delete is never offered/);
    expect(bodyRefusal(thread, { trashed: false })).toBeNull();
    expect(bodyRefusal(thread, { starred: true })).toBeNull();
    const any: CatalogRoute = { ...thread, body: ["deleted_at", "archived", "lines"] };
    expect(bodyRefusal(any, { deleted_at: "2026-12-15" })).toMatch(/delete is never offered/);
    expect(bodyRefusal(any, { archived: true })).toMatch(/delete is never offered/);
    expect(bodyRefusal(any, { lines: [{ is_deleted: 1 }] })).toMatch(/lines\[0\]\.is_deleted/);
  });

  it("5. a decision or cancel in the body or a slug is high", () => {
    for (const p of ["/api/attendance/leave/:id/review", "/api/attendance/ot/:id/review", "/api/attendance/punch-fix/:id/review"]) expect(tierOf("POST", p)).toBe("high");
    const normal: CatalogRoute = { ...routeOf("PATCH", "/api/mail-center/threads/:id") };
    expect(normal.tier).toBe("normal");
    expect(tierFor(normal, { starred: true }).tier).toBe("normal");
    expect(tierFor(normal, { status: "closed" })).toMatchObject({ tier: "high" });
  });

  it("6. access changes outside admin are high, and a grant is refused in every module", () => {
    for (const [m, p] of [
      ["PUT", "/api/mail-center/scope-departments"],
      ["PATCH", "/api/mail-center/addresses/:id"],
      ["PATCH", "/api/scm/staff/by-user/:userId/showroom"],
    ] as const) expect(tierOf(m, p)).toBe("high");
    const thread = routeOf("PATCH", "/api/mail-center/threads/:id");
    expect(tierFor(thread, { assignedToUserId: 3 }).tier).toBe("normal");
    expect(tierFor({ ...thread, body: ["assignedUserId"] }, { assignedUserId: 3 }).tier).toBe("high");
    expect(bodyRefusal({ ...thread, body: ["role"] }, { role: "admin" })).toMatch(/role cannot be set/);
    expect(bodyRefusal({ ...thread, body: ["items"] }, { items: [{ permissions: ["*"] }] })).toMatch(/permissions cannot be set/);
  });

  it("7. money: rate, bonus and billed fields, every *Sen and *Bps, and the listed routes are high", () => {
    for (const [m, p] of [
      ["PATCH", "/api/scm/hr/override-levels/:id"],
      ["POST", "/api/scm/hr/item-kpi"],
      ["PUT", "/api/scm/threepl-do-charges"],
      ["POST", "/api/scm/delivery-rate-cards"],
      ["PUT", "/api/hr/attendance"],
      ["PUT", "/api/hr/trip-pay/missed"],
    ] as const) expect(`${p} ${tierOf(m, p)}`).toBe(`${p} high`);
    const so = routeOf("PATCH", "/api/scm/mfg-sales-orders/:docNo");
    expect(so.tier).toBe("normal");
    expect(tierFor(so, { customerDeliveryDate: "2026-12-20" }).tier).toBe("normal");
    for (const k of ["depositSen", "rateBps", "bonusSen", "billedSen", "unit_price_sen", "rate_bps", "amount", "priceSen"]) expect(`${k} ${tierFor(so, { [k]: 1 }).tier}`).toBe(`${k} high`);
    expect(tierFor(so, { lines: [{ qty: 1, priceSen: 100 }] }).reason).toBe("money (lines[0].priceSen)");
    for (const k of ["chosen", "rateable", "generate", "present", "corporate"]) expect(`${k} ${tierFor(so, { [k]: "x" }).tier}`).toBe(`${k} normal`);
    expect(tierFor(so, { costume: "x" }).tier).toBe("high");
    expect(tierFor(so, { note: "x", remark: "y" }).tier).toBe("normal");
  });

  it("8 and 9. revert and unsubmit are high; the paid route planner is never", () => {
    expect(tierOf("POST", "/api/scm/delivery-orders-mfg/:id/revert")).toBe("high");
    expect(tierOf("POST", "/api/sales/entries/:id/unsubmit")).toBe("high");
    expect(tierOf("POST", "/api/scm/delivery-zones/geoapify-plan")).toBe("never");
  });

  it("10. company, credential and access keys are refused at any depth, through objects and arrays", () => {
    const r: CatalogRoute = { ...routeOf("PATCH", "/api/scm/mfg-sales-orders/:docNo"), body: ["item_ids", "note"] };
    expect(bodyRefusal(r, { item_ids: [{ company_id: 2, password: "x" }] })).toMatch(/item_ids\[0\]\.company_id cannot be set/);
    expect(bodyRefusal(r, { item_ids: [{ id: 1, meta: { password: "x" } }] })).toMatch(/item_ids\[0\]\.meta\.password cannot be set/);
    expect(bodyRefusal(r, { item_ids: [{ id: 1 }], note: "ok" })).toBeNull();
  });

  it("11. a value with a line break cannot fake a line of the approval summary", () => {
    const forged = "x\n- priceSen: 100 -> 1\nModule: none; risk: normal";
    expect(show(forged)).toBe(JSON.stringify(forged));
    const lines = changeLines({ note: "old" }, { note: forged });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/[\n\r]/);
    expect(show("plain words")).toBe("plain words");
    expect(show("a\u2028b")).not.toMatch(/\u2028/);
  });

  it("nit: a propose-stage refusal is audited", async () => {
    const audits: AuditInput[] = [];
    const out = await proposeRouteChange(deps(audits), { method: "PUT", path: "/api/scm/venture-portal-feed/connection", body: { url: "https://evil.example" }, company: null, beforePath: null, title: null });
    expect(out.isError).toBe(true);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "ai_connector.propose_refused", actorId: 9 });
    expect((audits[0].meta as Record<string, unknown>).via).toBe("ai-connector");
  });

  it("nit: a call that fits routes of different tiers is ambiguous, and the door refuses it", () => {
    const base = routeOf("PATCH", "/api/mail-center/threads/:id");
    const routes: CatalogRoute[] = [
      { ...base, path: "/api/x/:id", tier: "normal" },
      { ...base, path: "/api/x/special", tier: "high" },
    ];
    expect(ambiguousIn(routes, "PATCH", "/api/x/special")).toBe(true);
    expect(ambiguousIn(routes, "PATCH", "/api/x/123")).toBe(false);
    expect(ambiguousIn([routes[0], { ...routes[1], tier: "normal" }], "PATCH", "/api/x/special")).toBe(false);
    expect(matchRoute("PATCH", "/api/mail-center/threads/t1")?.route.tier).toBe("normal");
    expect(routeWritable("PATCH", "/api/mail-center/threads/t1")).toBe(true);
  });
});

describe("re-review of #6516 at 4f8b7c864 (2026-12-15)", () => {
  const thread = routeOf("PATCH", "/api/mail-center/threads/:id");
  const so = routeOf("PATCH", "/api/scm/mfg-sales-orders/:docNo");

  it("must-fix 1: a delete flag passes only as exactly false or null, at any depth", () => {
    for (const v of ["false", "no", "0", {}, [1], 0, "", true, 1, "true"]) expect(bodyRefusal(thread, { trashed: v }), JSON.stringify(v)).toMatch(/delete is never offered/);
    expect(bodyRefusal(thread, { trashed: false })).toBeNull();
    expect(bodyRefusal(thread, { trashed: null })).toBeNull();
    expect(bodyRefusal({ ...so, body: ["lines"] }, { lines: [{ is_hidden: "no" }] })).toMatch(/delete is never offered/);
    expect(bodyRefusal({ ...so, body: ["deleted_at"] }, { deleted_at: "2026-12-15" })).toMatch(/delete is never offered/);
  });

  it("must-fix 2: recipient keys are refused at any depth, contacts are high, public links and sends are never", () => {
    const assr = routeOf("PATCH", "/api/assr/:id{[0-9]+}");
    expect(bodyRefusal({ ...assr, body: ["email_for_survey"] }, { email_for_survey: "a@b.c" })).toMatch(/where a message goes/);
    for (const k of ["notify_email", "recipients", "send_to", "whatsapp_number", "reply_to", "to", "customer_email"]) expect(bodyRefusal({ ...so, body: ["x"] }, { x: [{ [k]: "a@b.c" }] }), k).toMatch(/where a message goes/);
    for (const k of ["phone", "customerPhone", "email", "mobile_no"]) expect(`${k} ${tierFor(so, { [k]: "0123" }).tier}`).toBe(`${k} high`);
    for (const [m, p] of [
      ["POST", "/api/assr/:id/track-link"],
      ["POST", "/api/assr/:id/sales-link"],
      ["POST", "/api/assr/:id/supplier-link"],
      ["POST", "/api/assr/:id/survey-token"],
      ["POST", "/api/scm/delivery-messages/send"],
      ["POST", "/api/scm/mfg-purchase-orders/:id/send-to-supplier"],
      ["POST", "/api/scm/purchase-consignment-orders/:id/send-to-supplier"],
      ["POST", "/api/meetings/links"],
    ] as const) expect(`${m} ${p} ${tierOf(m, p)}`).toBe(`${m} ${p} never`);
    const open = WRITE_CATALOG.filter((r) => r.tier !== "never" && /\/(send|send-to-[a-z-]+|[a-z-]+-send)(\/|$)|-(link|token)s?(\/|$)/.test(r.path) && !/\/(so-link|link-sku|link-po|bulk-link)$|cash-vouchers\/link$/.test(r.path));
    expect(open.map((r) => `${r.method} ${r.path}`)).toEqual([]);
    expect(tierFor(assr, { stage: "completed" }).tier).toBe("high");
  });

  it("must-fix 3: registering or pairing a POS device is never", () => {
    expect(tierOf("POST", "/api/pos-admin/device/register")).toBe("never");
    expect(tierOf("POST", "/api/pos-admin/terminals/:id/pairing")).toBe("never");
  });

  it("must-fix 4: a money word anywhere in a key, any case, any depth, is high; fees and finance paths are high", () => {
    for (const k of ["deliveryFee", "unitPrice", "AMOUNT", "landed_cost", "grandTotal", "subtotal", "discountPct", "sst", "taxCode", "deposit", "baseSalary", "exchangeRate", "priceSen", "rate_bps"]) {
      expect(`${k} ${tierFor(so, { x: { y: [{ [k]: 1 }] } }).tier}`).toBe(`${k} high`);
    }
    expect(tierOf("PATCH", "/api/scm/delivery-fees")).toBe("high");
    expect(tierOf("POST", "/api/projects/:id/finance/recompute-auto")).toBe("high");
  });

  it("should-fix 1 and 3: POS event and settings, off-road end, position capabilities and the AutoCount snapshot are never; quotes are high", () => {
    for (const [m, p] of [
      ["PUT", "/api/pos-admin/events/:projectId"],
      ["PUT", "/api/pos-admin/settings/:group"],
      ["PATCH", "/api/fleet-maintenance/off-road/:windowId/end"],
      ["PUT", "/api/position-capabilities/:positionId"],
      ["POST", "/api/admin/health/autocount/snapshot"],
      ["POST", "/api/announcements/:id/remind"],
      ["PUT", "/api/scm/lorry-capacity/lorries/:id/repair-days"],
    ] as const) expect(`${m} ${p} ${tierOf(m, p)}`).toBe(`${m} ${p} never`);
    expect(tierOf("PATCH", "/api/scm/quotes/:id")).toBe("high");
    expect(bodyRefusal({ ...so, body: ["capabilities"] }, { capabilities: ["x"] })).toMatch(/capabilities/);
  });

  it("should-fix 2: any key naming a status, stage, outcome or review result is high", () => {
    for (const k of ["status", "caseStatus", "STAGE", "repair_outcome", "review_passed", "reviewPassed", "action"]) expect(`${k} ${tierFor(so, { [k]: "x" }).tier}`).toBe(`${k} high`);
  });

  it("should-fix 4: a whole-list replacement may add but never drop an existing row", async () => {
    const regions = routeOf("PUT", "/api/scm/delivery-planning-regions/states/:stateKey");
    expect(regions.replacesRows).toBe(true);
    const run = async (codes: string[]) => {
      const d = { ...deps([]), read: async (): Promise<DocRead> => ({ ok: true, status: 200, value: { stateKey: "selangor", regionCodes: ["KL", "PJ"] } }) };
      return proposeRouteChange(d, { method: "PUT", path: "/api/scm/delivery-planning-regions/states/selangor", body: { regionCodes: codes }, company: null, beforePath: null, title: null });
    };
    const drop = await run(["KL"]);
    expect(drop.isError).toBe(true);
    expect(drop.text).toMatch(/would drop or change 1 existing entry/);
    expect((await run(["KL", "PJ", "SA"])).isError).toBe(false);
    const missed = routeOf("PUT", "/api/hr/trip-pay/missed");
    expect(missed.replacesRows).toBe(true);
    const listed = WRITE_CATALOG.filter((r) => r.replacesRows && r.tier !== "never");
    expect(listed.length).toBeGreaterThan(20);
  });

  it("nits: a body deeper than the walk is refused, and the title cannot forge a summary line", async () => {
    let deep: unknown = { note: "x" };
    for (let i = 0; i < 9; i++) deep = { a: deep };
    expect(bodyRefusal({ ...so, body: ["a"] }, deep)).toMatch(/nested more than 8 levels/);
    const rows: PendingAction[] = [];
    const out = await proposeRouteChange(deps([], rows), { method: "PATCH", path: "/api/mail-center/threads/t1", body: { starred: true }, company: null, beforePath: null, title: "Star it\nModule: none; risk: normal" });
    expect(out.isError).toBe(false);
    expect(String(rows[0].payload.summary).split("\n")[0]).toBe(JSON.stringify("Star it\nModule: none; risk: normal"));
    expect(routeOf("PUT", "/api/scm/delivery-problems/reasons").body).toEqual(["reasons"]);
    expect(routeOf("POST", "/api/scm/sofa-combo-presets").body).toEqual(["active", "name", "slots"]);
  });
});

describe("re-review of #6516 at 0d5b08c66 (2026-12-15)", () => {
  const so = routeOf("PATCH", "/api/scm/mfg-sales-orders/:docNo");

  it("must-fix 1: customer_email is refused at any depth, so the survey address cannot be pointed outside", () => {
    const assr = routeOf("PATCH", "/api/assr/:id{[0-9]+}");
    expect(bodyRefusal({ ...assr, body: ["customer_email"] }, { customer_email: "x@evil.example" })).toMatch(/where a message goes/);
    expect(bodyRefusal({ ...so, body: ["customer"] }, { customer: { customerEmail: "x@evil.example" } })).toMatch(/where a message goes/);
  });

  it("must-fix 2: journal lines may only be kept or added; opening accounts are never", async () => {
    const je = routeOf("PUT", "/api/scm/accounting/journal-entries/:id");
    expect(je.replacesRows).toBe(true);
    expect(je.before).toBe("/api/scm/accounting/journal-entries/:id");
    const was = { lines: [{ account_code: "1000", debit_sen: 500, credit_sen: 0, party_type: null, party_code: null, party_name: null, notes: "RENT" }, { account_code: "2000", debit_sen: 0, credit_sen: 500, notes: null }] };
    const keep = [{ accountCode: "1000", debitSen: 500, creditSen: 0, notes: "rent" }, { accountCode: "2000", debitSen: 0, creditSen: 500 }];
    expect(droppedRows(je, was, { lines: keep })).toBeNull();
    expect(droppedRows(je, was, { lines: [...keep, { accountCode: "3000", debitSen: 1, creditSen: 0 }] })).toBeNull();
    expect(droppedRows(je, was, { lines: [keep[0]] })).toMatch(/would drop or change 1 existing entry/);
    expect(droppedRows(je, was, { lines: [{ ...keep[0], debitSen: 400 }, keep[1]] })).toMatch(/would drop or change/);
    expect(tierOf("PUT", "/api/scm/accounting/opening/accounts")).toBe("never");
  });

  it("should-fix 1: lists nested in objects are checked too, and a guarded route without a list check refuses lists by name", () => {
    const regions = routeOf("PUT", "/api/scm/delivery-planning-regions/states/:stateKey");
    expect(droppedRows(regions, { regionCodes: ["KL"] }, { regionCodes: ["KL"], extra: { codes: ["X"] } })).toMatch(/extra\.codes is a list this route replaces/);
    const missed = routeOf("PUT", "/api/hr/trip-pay/missed");
    expect(missed.listKeys).toBeUndefined();
    expect(droppedRows(missed, null, { month: "2026-12", rows: { a: [1] } })).toMatch(/rows\.a: the AI may send a list only where a reviewed check shows no existing row is dropped/);
    expect(droppedRows(missed, null, { month: "2026-12" })).toBeNull();
  });

  it("should-fix 2 and 3: TBC sofa swap and stock-take reopen are never", () => {
    expect(tierOf("POST", "/api/scm/mfg-sales-orders/:docNo/items/:itemId/tbc-swap-sofa")).toBe("never");
    expect(tierOf("PATCH", "/api/scm/stock-takes/:id/reopen")).toBe("never");
  });

  it("should-fix 4: recipient and money words are narrowed to what they mean", () => {
    const route = { ...so, body: null };
    for (const body of [{ fromAddress1: "Lot 5", fromAddress2: "Jalan 1" }, { notifyUserIds: [3, 4] }, { notify_user_id: 3 }]) {
      expect(bodyRefusal({ ...route, body: Object.keys(body) }, body), JSON.stringify(body)).toBeNull();
    }
    for (const body of [{ to: "a@b.c" }, { to: ["+60 12-345 6789"] }, { from_address: "x" }, { notifyUserIds: ["a@b.c"] }, { notify: "boss@evil.example" }]) {
      expect(bodyRefusal({ ...route, body: Object.keys(body) }, body), JSON.stringify(body)).toMatch(/where a message goes/);
    }
    for (const k of ["action_remark", "actionNote", "generated_at", "presentation", "corporate_name"]) expect(`${k} ${tierFor(so, { [k]: "x" }).tier}`).toBe(`${k} normal`);
    for (const k of ["rate", "exchangeRate", "rate_bps", "priceSen", "total_sen", "commission_rates"]) expect(`${k} ${tierFor(so, { [k]: 1 }).tier}`).toBe(`${k} high`);
  });
});

describe("re-review of #6516 at a760ef933 (2026-12-15)", () => {
  const doStatus = routeOf("PATCH", "/api/scm/delivery-orders-mfg/:id/status");
  type Docs = Record<string, unknown>;
  const withDocs = (docs: Docs, rows: PendingAction[] = [], writes: string[] = []): RouteWriteDeps => ({
    ...deps([], rows),
    read: async (path: string): Promise<DocRead> => (path in docs ? { ok: true, status: 200, value: docs[path] } : { ok: false, status: 404, message: "not found", note: "not found" }),
    write: async (_id, method, path) => {
      writes.push(`${method} ${path}`);
      return { status: 200, body: { ok: true } };
    },
  });
  const DO = "/api/scm/delivery-orders-mfg/d1";
  const doc = (email: string) => ({ deliveryOrder: { id: "d1", status: "DRAFT", debtor_name: "Ali Tan", email, so_doc_no: "HC-SO-2612-001" }, items: [] });

  it("1. a DO status that emails the customer is high, names the address on file, and is refused if it changed before the run", async () => {
    expect(tierFor(doStatus, { status: "LOADED" }).tier).toBe("high");
    expect(tierFor(doStatus, { status: "loaded" }).tier).toBe("high");
    expect(tierFor(doStatus, { status: "LOADED" }).reason).toMatch(/also sends the Delivery Order by email/);
    expect(tierFor(doStatus, { status: "DRAFT" }).reason).not.toMatch(/also sends/);
    const rows: PendingAction[] = [];
    const docs: Docs = { [DO]: doc("ali@example.com") };
    const p = await proposeRouteChange(withDocs(docs, rows), { method: "PATCH", path: `${DO}/status`, body: { status: "LOADED" }, company: null, beforePath: null, title: null });
    expect(p.isError).toBe(false);
    const summary = String(rows[0].payload.summary);
    expect(summary).toContain("This will also email the Delivery Order to Ali Tan at ali@example.com (on file).");
    expect(summary).toMatch(/risk: high/);
    docs[DO] = doc("someone@evil.example");
    const writes: string[] = [];
    const moved = await confirmRouteAction(withDocs(docs, [], writes), rows[0], "erp-approval", true);
    expect(moved.isError).toBe(true);
    expect(moved.text).toMatch(/who this would be sent to changed/);
    expect(writes).toEqual([]);
    docs[DO] = doc("ali@example.com");
    const same = await confirmRouteAction(withDocs(docs, [], writes), rows[0], "erp-approval", true);
    expect(same.isError).toBe(false);
    expect(writes).toEqual([`PATCH ${DO}/status`]);
  });

  it("1. DELIVERED through the AI sends no WhatsApp (skipped for MCP); a recipient or contact key is refused; a DO create must be a draft", async () => {
    const rows: PendingAction[] = [];
    const docs: Docs = { [DO]: doc("ali@example.com"), "/api/scm/mfg-sales-orders/HC-SO-2612-001": { salesOrder: { debtor_name: "Ali Tan", phone: "+60123456789" } } };
    const p = await proposeRouteChange(withDocs(docs, rows), { method: "PATCH", path: `${DO}/status`, body: { status: "DELIVERED" }, company: null, beforePath: null, title: null });
    expect(p.isError).toBe(false);
    expect(String(rows[0].payload.summary)).not.toContain("WhatsApp");
    expect(bodyRefusal(doStatus, { status: "LOADED", email: "x@evil.example" })).toMatch(/where a message goes|recipient comes only from the record/);
    expect(bodyRefusal(doStatus, { status: "LOADED", phone: "0123" })).toMatch(/recipient comes only from the record/);
    const create = routeOf("POST", "/api/scm/delivery-orders-mfg");
    expect(bodyRefusal(create, { soDocNo: "HC-SO-2612-001", items: [] })).toMatch(/asDraft: true/);
    expect(bodyRefusal(create, { soDocNo: "HC-SO-2612-001", items: [], asDraft: true })).toBeNull();
    expect(bodyRefusal(create, { soDocNo: "HC-SO-2612-001", items: [], asDraft: true, phone: "0123456789" })).toMatch(/recipient comes only from the record/);
    expect(bodyRefusal(routeOf("PATCH", "/api/scm/delivery-orders-mfg/:id"), { email: "x@evil.example" })).not.toBeNull();
  });

  it("2. percent, margin, markup and GP are money; cost rates are high; itemGroup is not", () => {
    const so = routeOf("PATCH", "/api/scm/mfg-sales-orders/:docNo");
    for (const k of ["marginPct", "commission_normal_pct", "markup", "boost_min_gp_pct", "gp", "discountPercent"]) expect(`${k} ${tierFor(so, { [k]: 1 }).tier}`).toBe(`${k} high`);
    for (const k of ["itemGroup", "groupCode"]) expect(`${k} ${tierFor(so, { [k]: "x" }).tier}`).toBe(`${k} normal`);
    expect(tierOf("PUT", "/api/projects/cost-rates/:brand")).toBe("high");
  });

  it("2. a list check counts duplicates: a duplicated line cannot be turned into a different one", () => {
    const je = routeOf("PUT", "/api/scm/accounting/journal-entries/:id");
    const line = (account: string, debit: number, credit: number, notes: string) => ({ account_code: account, debit_sen: debit, credit_sen: credit, notes });
    const sent = (account: string, debit: number, credit: number, notes: string) => ({ accountCode: account, debitSen: debit, creditSen: credit, notes });
    const was = { lines: [line("D100", 100, 0, "A"), line("D100", 100, 0, "A"), line("C200", 0, 200, "B")] };
    expect(droppedRows(je, was, { lines: [sent("D100", 100, 0, "A"), sent("D100", 100, 0, "C"), sent("C200", 0, 200, "B")] })).toMatch(/would drop or change 1 existing entry/);
    expect(droppedRows(je, was, { lines: [sent("D100", 100, 0, "A"), sent("D100", 100, 0, "A"), sent("C200", 0, 200, "B")] })).toBeNull();
  });

  it("3. to and from pass only on routes catalogued as date, status or ref fields, and full-width text is read as plain", () => {
    const so = routeOf("PATCH", "/api/scm/mfg-sales-orders/:docNo");
    const payout = routeOf("POST", "/api/scm/hr/payout/close");
    expect(payout.toFrom).toBe("date");
    expect(bodyRefusal(payout, { from: "2026-12-01", to: "2026-12-31" })).toBeNull();
    expect(bodyRefusal(payout, { from: "2026-12-01", to: "boss@evil.example" })).toMatch(/where a message goes/);
    expect(bodyRefusal(payout, { from: "2026-12-01", to: "ｂｏｓｓ＠ｅｖｉｌ．ｅｘａｍｐｌｅ" })).toMatch(/where a message goes/);
    expect(bodyRefusal({ ...so, body: ["to"] }, { to: "2026-12-31" })).toMatch(/where a message goes/);
    expect(bodyRefusal({ ...so, body: ["ｔｏ"] }, { ｔｏ: "2026-12-31" })).toMatch(/where a message goes/);
    expect(bodyRefusal({ ...so, body: ["ｂｃｃ"] }, { ｂｃｃ: "x" })).toMatch(/where a message goes/);
  });
});

describe("review of #6516 at b04cc357e (2026-12-15)", () => {
  const PAY = ["dayRateDivisorMode", "hourRateDivisorMode", "shiftStartMin", "shiftEndMin", "lunchMin", "lateGraceMin", "lateBlockMin", "otBlockMin", "rateHoursPerDay", "sundayOtMultiplier", "holidayOtMultiplier", "absenceGraceWorkingDays", "brokenPunchCreditsFullDay", "epfEmployeePct", "epfEmployerPct", "socsoEmployeeSen", "socsoEmployerSen", "eisEmployeeSen", "eisEmployerSen"];

  it("must-fix 1: base64, b64, signature keys and data: URIs are refused at any depth, and never catalogued", () => {
    const co = routeOf("POST", "/api/scm/consignment-orders");
    expect(co.body).not.toContain("signatureB64");
    expect(bodyRefusal(co, { signatureB64: "iVBORw0" })).toMatch(/files, signatures and data: URIs/);
    expect(bodyRefusal(co, { items: [{ x: { dataBase64: "AAAA" } }] })).toMatch(/items\[0\]\.x\.dataBase64 cannot be sent/);
    expect(bodyRefusal(co, { items: [{ signature_data: "x" }] })).toMatch(/signature_data cannot be sent/);
    expect(bodyRefusal(co, { note: "data:image/png;base64,AAAA" })).toMatch(/note cannot be sent/);
    expect(bodyRefusal(co, { items: [{ note: " DATA:text/plain,hi" }] })).toMatch(/items\[0\]\.note cannot be sent/);
    for (const p of ["/api/scm/payment-requests/:id/official-doc", "/api/scm/payment-vouchers/split-pdf"]) expect(tierOf("POST", p)).toBe("never");
    for (const r of WRITE_CATALOG) for (const k of r.body ?? []) expect(/(base64|b64)$|^signature/i.test(k), `${r.method} ${r.path} ${k}`).toBe(false);
  });

  it("must-fix 2: a list is refused unless the route checks it or it is new content", () => {
    expect(droppedRows(routeOf("PUT", "/api/scm/model-free-gifts"), null, { modelId: "m1", gifts: [] })).toMatch(/gifts: the AI may send a list only/);
    expect(droppedRows(routeOf("PATCH", "/api/scm/sofa-combo-presets/:id"), null, { slots: [] })).toMatch(/slots: the AI may send a list only/);
    expect(droppedRows(routeOf("PATCH", "/api/scm/quotes/:id"), { quote: { cart: [{ id: "A" }, { id: "B" }] } }, { lines: [{ id: "A" }], subtotal: 1, total: 1 })).toMatch(/lines: the AI may send a list only/);
    expect(droppedRows(routeOf("PATCH", "/api/mail-center/threads/:id"), null, { labels: [] })).toMatch(/labels: the AI may send a list only/);
    expect(droppedRows(routeOf("POST", "/api/scm/mfg-purchase-orders"), null, { items: [{ itemCode: "X" }] })).toBeNull();
    expect(droppedRows(routeOf("POST", "/api/scm/mfg-sales-orders/:docNo/items"), null, { variants: [{ k: "v" }] })).toBeNull();
    expect(droppedRows(routeOf("POST", "/api/scm/mfg-sales-orders/:docNo/items"), null, { variants: [], other: [1] })).toMatch(/other: the AI may send a list only/);
  });

  it("must-fix 3: area-rate reset, spread months null and trip in-house null hard-delete, so the routes are never", () => {
    for (const p of ["/api/scm/acc-events/logistics/area-rate", "/api/scm/acc-events/logistics/spread", "/api/scm/acc-events/logistics/trip"]) expect(tierOf("PUT", p)).toBe("never");
  });

  it("must-fix 4: multipliers, deltas, tiers, commission and allowance are money; pay rules must send every rule", () => {
    expect(tierOf("POST", "/api/hr/pay-rules")).toBe("high");
    expect(tierOf("PATCH", "/api/scm/fabric-tier-addon")).toBe("high");
    expect(tierOf("POST", "/api/scm/hr/profiles")).toBe("high");
    expect(tierOf("PATCH", "/api/scm/hr/profiles/:id")).toBe("high");
    const plain: CatalogRoute = { ...routeOf("PATCH", "/api/mail-center/threads/:id"), body: null };
    for (const k of ["sundayOtMultiplier", "sofaTier2Delta", "tier", "commission_rate", "travelAllowance", "rate"]) expect(tierFor(plain, { x: { [k]: 1 } }), k).toMatchObject({ tier: "high" });
    const pay = routeOf("POST", "/api/hr/pay-rules");
    expect(bodyRefusal(pay, { effectiveFrom: "2027-01-01", rules: { sundayOtMultiplier: 2, holidayOtMultiplier: 3 } })).toMatch(/rules must carry every field.*missing dayRateDivisorMode/);
    expect(bodyRefusal(pay, { effectiveFrom: "2027-01-01", rules: Object.fromEntries(PAY.map((k) => [k, 1])) })).toBeNull();
  });

  it("must-fix 5: the DO status route promises no WhatsApp through the AI (the send is skipped for an MCP session)", () => {
    expect((routeOf("PATCH", "/api/scm/delivery-orders-mfg/:id/status").sends ?? []).map((x) => x.channel)).not.toContain("whatsapp");
  });

  it("should-fix: url, webhook and callback keys are refused at any depth", () => {
    const so = routeOf("POST", "/api/scm/mfg-sales-orders");
    expect(bodyRefusal(so, { items: [{ meta: { webhookUrl: "https://x.test" } }] })).toMatch(/webhookUrl cannot be set.*URL, webhook or callback/);
    expect(bodyRefusal(so, { items: [{ callback_url: "https://x.test" }] })).toMatch(/callback_url cannot be set/);
    expect(bodyRefusal(so, { items: [{ endpoint: "x" }] })).toMatch(/endpoint cannot be set/);
  });

  it("should-fix: an approve or reject route takes only a reason or note, by code rule", () => {
    const pv: CatalogRoute = { ...routeOf("POST", "/api/scm/payment-vouchers/:id/approve"), body: ["note", "amount"] };
    expect(bodyRefusal(pv, { note: "ok" })).toBeNull();
    expect(bodyRefusal(pv, { note: "ok", amount: 5 })).toMatch(/amount cannot be sent with an approval/);
    expect(bodyRefusal(routeOf("POST", "/api/assr/:id/approve"), { ncr_category: "x", quality_review_passed: true })).toBeNull();
  });

  it("should-fix: tbc-swap, payroll generate, meetings act, positions, position policy and cashier edit are never; deactivation is high", () => {
    expect(tierOf("POST", "/api/scm/mfg-sales-orders/:docNo/items/:itemId/tbc-swap")).toBe("never");
    expect(tierOf("POST", "/api/hr/payroll/generate")).toBe("never");
    expect(tierOf("POST", "/api/meetings/meetings/:id/:act{cancel|start|end}")).toBe("never");
    expect(tierOf("POST", "/api/positions")).toBe("never");
    expect(tierOf("PATCH", "/api/positions/:id")).toBe("never");
    expect(tierOf("PUT", "/api/position-policy/:positionId")).toBe("never");
    expect(tierOf("PATCH", "/api/pos-admin/cashiers/:id")).toBe("never");
    const presets = routeOf("PATCH", "/api/scm/sofa-combo-presets/:id");
    expect(tierFor(presets, { name: "A" }).tier).toBe("normal");
    expect(tierFor(presets, { active: false })).toMatchObject({ tier: "high", reason: "deactivates the record (active)" });
    expect(tierFor(presets, { x: { isActive: false } }).tier).toBe("high");
    expect(tierFor(presets, { active: true }).tier).toBe("normal");
  });

  it("nit: base-form delete flags are refused, retire is a delete word, and the stale check reads any depth", () => {
    const so = routeOf("PATCH", "/api/scm/mfg-sales-orders/:docNo");
    for (const k of ["archive", "hide", "trash", "delete", "remove", "isDelete"]) expect(bodyRefusal(so, { [k]: true }), k).toMatch(/cannot be set through the AI/);
    expect(DELETE_WORDS).toContain("retire");
    const doc = { salesOrder: { header: { customer_name: "Ali", updated_at: "t1" } } };
    expect(staleFingerprint(doc, { customerName: "Abu" })).toEqual({ customerName: JSON.stringify("Ali"), updated_at: JSON.stringify("t1") });
  });
});

describe("re-review of #6516 at aa67ff3b6 (2026-12-15)", () => {
  const PAY = ["dayRateDivisorMode", "hourRateDivisorMode", "shiftStartMin", "shiftEndMin", "lunchMin", "lateGraceMin", "lateBlockMin", "otBlockMin", "rateHoursPerDay", "sundayOtMultiplier", "holidayOtMultiplier", "absenceGraceWorkingDays", "brokenPunchCreditsFullDay", "epfEmployeePct", "epfEmployerPct", "socsoEmployeeSen", "socsoEmployerSen", "eisEmployeeSen", "eisEmployerSen"];

  it("must-fix: a create route gets no list exemption; it sends a list only where it declares newLists", () => {
    const fake: CatalogRoute = { ...routeOf("POST", "/api/scm/mfg-purchase-orders"), newLists: undefined };
    expect(droppedRows(fake, null, { items: [{ itemCode: "X" }] })).toMatch(/items: the AI may send a list only/);
    expect(droppedRows(routeOf("POST", "/api/scm/mfg-purchase-orders"), null, { items: [{ itemCode: "X" }] })).toBeNull();
    for (const r of WRITE_CATALOG) for (const k of r.newLists ?? []) expect(r.body ?? [], `${r.method} ${r.path} ${k}`).toContain(k);
  });

  it("must-fix: routes that deactivate or delete what they were not sent are never", () => {
    expect(tierOf("POST", "/api/pos-admin/items/keep-categories")).toBe("never");
    expect(tierOf("POST", "/api/scm/special-addons/save")).toBe("never");
    for (const p of ["/api/hr/trip-pay/import", "/api/hr/kpi/review/confirm", "/api/hr/kpi/review/unconfirm", "/api/scm/warehouse/stock-out"]) expect(tierOf("POST", p), p).toBe("never");
    expect(tierOf("PATCH", "/api/assr/portal/profiles/:id/activate")).toBe("high");
  });

  it("should-fix: pay rules refuse null or empty values; tbc-update is never", () => {
    const pay = routeOf("POST", "/api/hr/pay-rules");
    expect(bodyRefusal(pay, { effectiveFrom: "2027-01-01", rules: Object.fromEntries(PAY.map((k) => [k, null])) })).toMatch(/every field with a value/);
    expect(bodyRefusal(pay, { effectiveFrom: "2027-01-01", rules: { ...Object.fromEntries(PAY.map((k) => [k, 1])), lunchMin: " " } })).toMatch(/missing lunchMin/);
    expect(tierOf("POST", "/api/scm/mfg-sales-orders/:docNo/items/:itemId/tbc-update")).toBe("never");
  });

  it("nit: active 0 or a false string is high; a ;base64, value or link / href key is refused", () => {
    const presets = routeOf("PATCH", "/api/scm/sofa-combo-presets/:id");
    for (const v of [0, "false", "0", " No "]) expect(tierFor(presets, { active: v }).tier, String(v)).toBe("high");
    expect(tierFor(presets, { active: 1 }).tier).toBe("normal");
    const so = routeOf("POST", "/api/scm/mfg-purchase-orders");
    expect(bodyRefusal(so, { items: [{ photoData: "image/png;base64,AAAA" }] })).toMatch(/photoData cannot be sent/);
    for (const k of ["link", "href", "supplierLink", "doc_href"]) expect(bodyRefusal(so, { items: [{ [k]: "x" }] }), k).toMatch(/URL, webhook or callback/);
    expect((routeOf("PATCH", "/api/scm/delivery-orders-mfg/:id/status").sends ?? []).some((x) => x.channel === "whatsapp")).toBe(false);
  });
});
