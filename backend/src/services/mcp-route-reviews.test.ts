import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import type { DocRead } from "./mcp-get-document";
import { WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";
import { bodyRefusal, tierFor } from "./mcp-route-writes";
import { reviewRoute, type ReviewDeps } from "./mcp-route-reviews";

const routeOf = (method: string, path: string): CatalogRoute => {
  const r = WRITE_CATALOG.find((x) => x.method === method && x.path === path);
  if (!r) throw new Error(`${method} ${path} is not in the catalog`);
  return r;
};

function person(perms: string[], extra: Partial<AuthUser> = {}): AuthUser {
  return { id: 9, email: "boss@houzs.test", name: "Boss", status: "active", permissions: perms, permissions_set: new Set(perms), page_access: { sales: "full" }, scm_l2_configured: false, scope_to_pic: false, position_capabilities: [], position_policy: null, ...extra } as unknown as AuthUser;
}

type Docs = Record<string, unknown>;
const depsOf = (user: AuthUser, docs: Docs): ReviewDeps => ({
  user,
  read: async (path: string): Promise<DocRead> => (path in docs ? { ok: true, status: 200, value: structuredClone(docs[path]) } : { ok: false, status: 404, message: "not found", note: "not found" }),
});

const ROLES = { roles: [{ id: 2, name: "Sales", permissions: ["scm.sales.read"], scope_to_pic: true }, { id: 3, name: "Owner", permissions: ["*"], scope_to_pic: false }] };
const PAGES = { roles: [{ role_id: 2, has_rows: true, levels: { sales: "full" } }, { role_id: 3, has_rows: false, levels: {} }] };
const POLICY = {
  positions: [
    { id: 77, name: "Super Admin", effective: { cohort: "god", can_move_money: true, can_write_config: true } },
    { id: 12, name: "Sales Executive", effective: { cohort: "sales", can_move_money: false, can_write_config: false } },
    { id: 13, name: "Accounts", effective: { cohort: "office", can_move_money: true, can_write_config: false } },
  ],
};
const CAPS = { grants: [{ position_id: 12, capability: "sales.quote" }, { position_id: 13, capability: "acc.pay" }], god: { "77": true, "12": false, "13": false } };
const base: Docs = {
  "/api/roles": ROLES,
  "/api/roles/page-access": PAGES,
  "/api/position-policy": POLICY,
  "/api/position-capabilities": CAPS,
  "/api/departments": { departments: [{ id: 4, name: "Office" }, { id: 5, name: "Sales Team" }] },
  "/api/positions/77/page-access": { page_access: {} },
  "/api/positions/12/page-access": { page_access: { sales: { level: "full" } } },
  "/api/positions/13/page-access": { page_access: { accounting: { level: "full" } } },
  "/api/users?q=new%40houzs.test": { users: [] },
  "/api/users?q=gone%40houzs.test": { users: [{ id: 30, email: "gone@houzs.test", status: "disabled" }] },
  "/api/users?q=x%40gmail.com": { users: [] },
};
const JD_PAGES = { "scm.sales.orders": "edit", "scm.sales.delivery": "view", "scm.sales.invoices": "view" };
const manager = () => person(["users.manage", "users.read", "roles.read", "scm.sales.read"], { position_capabilities: ["sales.quote"], page_access: { sales: "full", ...JD_PAGES } as AuthUser["page_access"] });
const officeOnly = () => person(["users.manage", "users.read", "roles.read", "scm.sales.read"], { position_capabilities: ["sales.quote"] });
const invite = routeOf("POST", "/api/users/invite");

describe("review of #6543 at e95506e41 (2026-12-15)", () => {
  it("must-fix 1: an invite is refused for a god position, a position beyond the approver, or an email that already has an account", async () => {
    const god = await reviewRoute(depsOf(manager(), base), invite, {}, { email: "new@houzs.test", role_id: 2, position_id: 77 }, null, null);
    expect(god).toMatchObject({ ok: false, why: expect.stringMatching(/Position Super Admin .*full super admin/) });
    const money = await reviewRoute(depsOf(manager(), base), invite, {}, { email: "new@houzs.test", role_id: 2, position_id: 13 }, null, null);
    expect(money).toMatchObject({ ok: false, why: expect.stringMatching(/capability acc.pay.*page accounting at full.*moving money/) });
    const existing = await reviewRoute(depsOf(person(["*"]), base), invite, {}, { email: "gone@houzs.test", role_id: 2 }, null, null);
    expect(existing).toMatchObject({ ok: false, why: expect.stringMatching(/already has an account/) });
    const ok = await reviewRoute(depsOf(manager(), base), invite, {}, { email: "new@houzs.test", role_id: 2, position_id: 12, department_id: 4, manager_id: 9 }, null, null);
    expect(ok.ok ? "" : ok.why).toBe("");
    const lines = ok.ok ? ok.lines.join("\n") : "";
    expect(lines).toMatch(/Position: Sales Executive \(#12\), capabilities sales.quote/);
    expect(lines).toMatch(/Department: Office \(#4\)/);
    expect(lines).toMatch(/Manager: #9/);
    expect(lines).not.toMatch(/Outside the company domain/);
  });

  it("should-fix 5: an invite to another domain says so", async () => {
    const r = await reviewRoute(depsOf(manager(), base), invite, {}, { email: "x@gmail.com", role_id: 2 }, null, null);
    expect(r.ok && r.lines.join("\n")).toMatch(/Outside the company domain: gmail.com is not @houzs.test/);
  });

  it("must-fix 2: an amendment with a REMOVE line or a qty of 0 is refused", async () => {
    const amend = routeOf("PATCH", "/api/scm/po-amendments/:id/approve");
    const doc = (lines: unknown[]) => ({ amendment: { id: "a1", amendment_no: "AMD-1", po_number: "PO-1", status: "PENDING", reason: "x", header_changes: {} }, lines });
    expect(await reviewRoute(depsOf(person(["*"]), {}), amend, { id: "a1" }, {}, doc([{ id: "l1", change_type: "REMOVE", purchase_order_item_id: "p1", old_snapshot: { itemCode: "A" } }]), null)).toMatchObject({ ok: false, why: expect.stringMatching(/contains line removals .*approve it in the ERP/) });
    expect(await reviewRoute(depsOf(person(["*"]), {}), amend, { id: "a1" }, {}, doc([{ id: "l1", change_type: "QTY", new_qty: 0, purchase_order_item_id: "p1" }]), null)).toMatchObject({ ok: false });
    expect((await reviewRoute(depsOf(person(["*"]), {}), amend, { id: "a1" }, {}, doc([{ id: "l1", change_type: "QTY", new_qty: 2, purchase_order_item_id: "p1" }]), null)).ok).toBe(true);
  });

  it("should-fix 1 and 2: a member whose role or position reaches beyond the approver cannot be changed; disabling names the lost mailbox grants", async () => {
    const member = routeOf("PATCH", "/api/users/:id");
    const users = { users: [{ id: 21, email: "o@houzs.test", role_id: 3, status: "active", position_id: null }, { id: 22, email: "s@houzs.test", role_id: 2, status: "active", position_id: 77 }, { id: 23, email: "t@houzs.test", role_id: 2, status: "active", position_id: 12 }] };
    expect(await reviewRoute(depsOf(manager(), base), member, { id: "21" }, { status: "disabled" }, users, null)).toMatchObject({ ok: false, why: expect.stringMatching(/current role Owner/) });
    expect(await reviewRoute(depsOf(manager(), base), member, { id: "22" }, { status: "disabled" }, users, null)).toMatchObject({ ok: false, why: expect.stringMatching(/position Super Admin/) });
    const ok = await reviewRoute(depsOf(manager(), base), member, { id: "23" }, { status: "disabled" }, users, null);
    expect(ok.ok && ok.lines.join("\n")).toMatch(/permanently removes their shared-mailbox grants: re-enabling does not restore them/);
    const role = routeOf("PATCH", "/api/roles/:id");
    expect(await reviewRoute(depsOf(manager(), base), role, { id: "3" }, { name: "Renamed" }, ROLES, null)).toMatchObject({ ok: false, why: expect.stringMatching(/Role Owner already/) });
    const pages = routeOf("PATCH", "/api/roles/:id/page-access");
    expect(await reviewRoute(depsOf(manager(), base), pages, { id: "3" }, { entries: [{ pageKey: "sales", level: "none" }] }, PAGES, null)).toMatchObject({ ok: false, why: expect.stringMatching(/Role Owner already/) });
  });

  it("should-fix 4: a sales change request shows items and payments added and removed, and a removal is refused", async () => {
    const approve = routeOf("POST", "/api/sales/entries/change-requests/:reqId/approve");
    expect(approve.review).toBe("sales-change");
    const list = (payload: unknown) => ({ requests: [{ id: 5, entry_id: 40, doc_no: "SE-1", customer_name: "Ali", summary: "fix", status: "pending", payload: JSON.stringify(payload) }] });
    const docs: Docs = { "/api/sales/entries/40": { entry: { remark: "a" }, items: [{ item_code: "SOFA", qty: 1, unit_price: 100 }], payments: [{ paid_at: "2026-12-01", payment_method: "CASH", amount: 100 }] } };
    const ok = await reviewRoute(depsOf(person(["*"]), docs), approve, { reqId: "5" }, {}, list({ remark: "b", items: [{ item_code: "SOFA", qty: 2, unit_price: 100 }, { item_code: "BED", qty: 1, unit_price: 50 }], payments: [{ paid_at: "2026-12-01", payment_method: "CASH", amount: 100 }, { paid_at: "2026-12-02", payment_method: "CARD", amount: 50 }] }), null);
    const lines = ok.ok ? ok.lines.join("\n") : "";
    expect(lines).toMatch(/- remark: a -> b/);
    expect(lines).toMatch(/Items added: BED x1 @ RM 50/);
    expect(lines).toMatch(/Payments added: 2026-12-02 CARD RM 50/);
    const gone = await reviewRoute(depsOf(person(["*"]), docs), approve, { reqId: "5" }, {}, list({ payments: [] }), null);
    expect(gone).toMatchObject({ ok: false, why: expect.stringMatching(/removes payment 2026-12-01 CASH RM 100: approve it in the ERP/) });
  });

  it("should-fix 3 and nits: meeting organizer, website, supplier change, lorry day date, transfer moves", () => {
    const meeting = routeOf("POST", "/api/meetings/meetings");
    expect(meeting.body).not.toContain("organizer");
    expect(bodyRefusal(meeting, { title: "x", organizer: "boss@houzs.test" })).toMatch(/does not read organizer/);
    expect(bodyRefusal(routeOf("POST", "/api/scm/suppliers"), { name: "S", website: "https://x.test" })).toMatch(/website cannot be set/);
    expect(tierFor(routeOf("PATCH", "/api/scm/mfg-purchase-orders/:id"), { supplierId: "s2" })).toMatchObject({ tier: "high", reason: "the supplier (supplierId)" });
    expect(routeOf("POST", "/api/scm/lorry-routes/day").body).toEqual(["date"]);
    const moves = routeOf("POST", "/api/scm/mrp/transfer-suggestions/approve");
    expect(bodyRefusal(moves, { moves: [{ suggestionId: "s1", fromWarehouseId: "w1", qty: 1 }], transferDate: "2026-12-20" })).toBeNull();
    expect(bodyRefusal(moves, { moves: [], amount: 5 })).toMatch(/amount cannot be sent with an approval/);
  });
});

describe("re-review of #6543 at dd7c732dd (2026-12-15)", () => {
  it("must-fix: a Sales department alone cannot lift an invitee above the approver (Sales JD override, as sign-in applies it)", async () => {
    const sales = await reviewRoute(depsOf(officeOnly(), base), invite, {}, { email: "new@houzs.test", role_id: 2, department_id: 5 }, null, null);
    expect(sales).toMatchObject({ ok: false, why: expect.stringMatching(/page scm.sales.orders at edit/) });
    const office = await reviewRoute(depsOf(officeOnly(), base), invite, {}, { email: "new@houzs.test", role_id: 2, department_id: 4 }, null, null);
    expect(office.ok ? "" : office.why).toBe("");
    expect(office.ok && office.lines.join("\n")).toMatch(/Department: Office \(#4\)/);
    const holds = await reviewRoute(depsOf(manager(), base), invite, {}, { email: "new@houzs.test", role_id: 2, department_id: 5 }, null, null);
    expect(holds.ok ? "" : holds.why).toBe("");
  });

  it("must-fix: re-enabling or re-roling a member in a Sales department checks the access sign-in would give", async () => {
    const member = routeOf("PATCH", "/api/users/:id");
    const users = { users: [{ id: 24, email: "r@houzs.test", role_id: 2, status: "disabled", position_id: null, department_id: 5, department_name: "Sales Team" }] };
    expect(await reviewRoute(depsOf(officeOnly(), base), member, { id: "24" }, { status: "active" }, users, null)).toMatchObject({ ok: false, why: expect.stringMatching(/page scm.sales.orders at edit/) });
    expect((await reviewRoute(depsOf(manager(), base), member, { id: "24" }, { status: "active" }, users, null)).ok).toBe(true);
  });

  it("nit: a role with no page-access rows is judged by the pages its permissions give, as sign-in does", async () => {
    const roles = { roles: [{ id: 6, name: "Projects", permissions: ["projects.read"], scope_to_pic: false }] };
    const docs: Docs = { ...base, "/api/roles": roles, "/api/roles/page-access": { roles: [{ role_id: 6, has_rows: false, levels: {} }] } };
    const approver = person(["users.manage", "users.read", "roles.read", "projects.read"], { page_access: {} as AuthUser["page_access"] });
    expect(await reviewRoute(depsOf(approver, docs), invite, {}, { email: "new@houzs.test", role_id: 6 }, null, null)).toMatchObject({ ok: false, why: expect.stringMatching(/page projects at partial/) });
  });

  it("should-fix: a sales change request lists qty and price changes on lines it keeps", async () => {
    const approve = routeOf("POST", "/api/sales/entries/change-requests/:reqId/approve");
    const docs: Docs = { "/api/sales/entries/40": { entry: {}, items: [{ id: 1, item_code: "SOFA", qty: 1, unit_price: 100, amount: 100, remarks: "a" }], payments: [{ id: 2, paid_at: "2026-12-01", payment_method: "CASH", amount: 100, remarks: "x" }] } };
    const before = { requests: [{ id: 5, entry_id: 40, doc_no: "SE-1", customer_name: "Ali", summary: "fix", payload: JSON.stringify({ items: [{ item_code: "SOFA", qty: 3, unit_price: 80, amount: 240, remarks: "a" }], payments: [{ paid_at: "2026-12-01", payment_method: "CASH", amount: 100, remarks: "y" }] }) }] };
    const r = await reviewRoute(depsOf(person(["*"]), docs), approve, { reqId: "5" }, {}, before, null);
    const lines = r.ok ? r.lines.join("\n") : "";
    expect(lines).toMatch(/Items changed: SOFA x1 @ RM 100: qty: 1 -> 3; unit_price: 100 -> 80; amount: 100 -> 240/);
    expect(lines).toMatch(/Payments changed: 2026-12-01 CASH RM 100: remarks: x -> y/);
  });

  it("nits: an AI-raised amendment may not set a line to 0, and a padded REMOVE is still a removal", async () => {
    for (const p of ["/api/scm/po-amendments", "/api/scm/mfg-sales-orders/:docNo/amendments"]) {
      const r = routeOf("POST", p);
      expect(bodyRefusal(r, { lines: [{ changeType: "QTY", newQty: 0 }] }), p).toMatch(/newQty cannot be 0 or less/);
      expect(bodyRefusal(r, { lines: [{ changeType: "QTY", newQty: -1 }] }), p).toMatch(/newQty cannot be 0 or less/);
    }
    const amend = routeOf("PATCH", "/api/scm/po-amendments/:id/approve");
    const doc = { amendment: { id: "a1", status: "PENDING", header_changes: {} }, lines: [{ id: "l1", change_type: " remove ", purchase_order_item_id: "p1" }] };
    expect(await reviewRoute(depsOf(person(["*"]), {}), amend, { id: "a1" }, {}, doc, null)).toMatchObject({ ok: false, why: expect.stringMatching(/line removals/) });
  });
});
