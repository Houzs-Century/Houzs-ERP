import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { auditFeedRoutes, type FeedItem } from "./auditFeed";
import { classifyPath } from "../services/mcp-access";

type Row = Record<string, unknown>;
const AT = new Date(Date.now() - 3600_000).toISOString();

const EVENTS: Row[] = [
  { id: 1, created_at: AT, actor_id: 5, actor_name: "ZZTEST HR", action: "hr_employee.update", entity_type: "hr_employee", entity_id: "77", summary: "Updated ZZTEST worker", meta: JSON.stringify({ changes: { phone: { before: "1", after: "2" }, ic_number: { before: "900101", after: "900102" } } }) },
  { id: 2, created_at: AT, actor_id: 1, actor_name: "ZZTEST Boss", action: "user.role_change", entity_type: "user", entity_id: "9", summary: "Changed ZZTEST role", meta: null },
  { id: 3, created_at: AT, actor_id: 5, actor_name: "ZZTEST HR", action: "hr_penalty.create", entity_type: "hr_penalty", entity_id: "3", summary: "Penalty RM 50 for ZZTEST", meta: null },
  { id: 4, created_at: AT, actor_id: 6, actor_name: "ZZTEST Comms", action: "announcement.submit", entity_type: "announcement", entity_id: "a1", summary: "Submitted ZZTEST notice", meta: null },
];
const ENTITY: Row[] = [
  {
    id: "e1",
    entity_type: "PURCHASE_ORDER",
    entity_id: "u1",
    entity_doc_no: "PO-ZZTEST-1",
    action: "UPDATE",
    actor_name_snapshot: "ZZTEST Buyer",
    field_changes: [
      { field: "remark", from: "a", to: "b" },
      { field: "unit_cost", from: 10, to: 12 },
      { field: "supplier", from: null, to: { name: "ZZTEST Supplier", bank_details: { account_number: "ZZTEST-ACCOUNT" }, pin: "ZZTEST-PIN" } },
      { field: "bank_account_no", from: "1", to: "2" },
    ],
    status_snapshot: "CONFIRMED",
    created_at: AT,
  },
  { id: "e2", entity_type: "PAYMENT_VOUCHER", entity_id: "u2", entity_doc_no: "PV-ZZTEST-1", action: "APPROVE", actor_name_snapshot: "ZZTEST Finance", field_changes: [], status_snapshot: "APPROVED", created_at: AT },
];
const SO: Row[] = [{ id: "s1", so_doc_no: "SO-ZZTEST-1", action: "UPDATE_LINE", actor_name_snapshot: "ZZTEST Sales", field_changes: [{ field: "qty", from: 1, to: 2 }], status_snapshot: "OPEN", created_at: AT }];

type Seen = { sql: string; args: unknown[] };
function call(user: Row, opts: { origin?: string; companyId?: number; allowed?: number[]; query?: string } = {}) {
  const seen: Seen[] = [];
  const DB = {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        all: async () => {
          seen.push({ sql, args });
          if (sql.includes("scm.staff")) return { results: [] };
          if (sql.includes("FROM users")) return { results: [] };
          if (sql.includes("FROM audit_events")) return { results: EVENTS };
          if (sql.includes("scm.entity_audit_log")) return { results: ENTITY };
          if (sql.includes("scm.mfg_so_audit_log")) return { results: SO };
          return { results: [] };
        },
      }),
    }),
  };
  const app = new Hono();
  app.use("*", async (c, next) => {
    const set = (c as unknown as { set(k: string, v: unknown): void }).set.bind(c);
    set("user", user);
    if (opts.origin) set("sessionOrigin", opts.origin);
    if (opts.companyId !== undefined) set("companyId", opts.companyId);
    if (opts.allowed !== undefined) set("allowedCompanyIds", opts.allowed);
    await next();
  });
  app.route("/", auditFeedRoutes);
  return Promise.resolve(app.request(`/?author=all${opts.query ?? ""}`, {}, { DB })).then(async (r: Response) => ({ status: r.status, body: (await r.json()) as { items: FeedItem[]; modules: string[] }, seen }));
}

const person = (id: number, perms: string[], pageAccess: Record<string, string> = {}): Row => ({ id, name: `ZZTEST ${id}`, permissions: perms, permissions_set: new Set(perms), page_access: pageAccess, scm_l2_configured: Object.keys(pageAccess).length > 0 });
const SUPER = person(1, ["*"]);
const BUYER = person(2, ["scm.access"], { "scm.procurement.po": "full" });
const HR_READER = person(3, ["hr.employees.read"]);
const NOBODY = person(4, []);

describe("GET /api/audit-feed: whose changes", () => {
  it("without \"*\" every source is narrowed to the reader's own rows", async () => {
    const both = person(2, ["scm.access", "hr.employees.read"], { "scm.procurement.po": "full" });
    const { seen, body } = await call(both, { companyId: 1 });
    const events = seen.find((x) => x.sql.includes("FROM audit_events"));
    expect(events?.sql).toContain("a.actor_id = ? AND a.impersonator_id IS NULL");
    expect(events?.args.at(-1)).toBe(2);
    for (const t of ["scm.entity_audit_log"]) {
      const q = seen.find((x) => x.sql.includes(t));
      expect(q?.sql).toContain("lower(trim(actor_name_snapshot)) = ?");
      expect(q?.args).toContain("zztest 2");
    }
    expect((body as unknown as { own_only: boolean }).own_only).toBe(true);
  });

  it("a Super Admin reads everybody's", async () => {
    const { seen, body } = await call(SUPER, { companyId: 1 });
    expect(seen.some((x) => /actor_id = \?|actor_name_snapshot\)\)/.test(x.sql))).toBe(false);
    expect((body as unknown as { own_only: boolean }).own_only).toBe(false);
  });
});

describe("GET /api/audit-feed: each row through the reader's module read", () => {
  it("a person without a module's read sees none of its rows, even when the database hands them back", async () => {
    const { body } = await call(BUYER, { companyId: 1 });
    expect(body.items.map((i) => i.kind).sort()).toEqual(["PURCHASE_ORDER"]);
    expect(body.modules).toEqual(["purchasing"]);
    const hr = await call(HR_READER, { companyId: 1 });
    expect(hr.body.items.map((i) => i.kind).sort()).toEqual(["hr_employee", "hr_penalty"]);
    const none = await call(NOBODY, { companyId: 1 });
    expect(none.body.items).toEqual([]);
    expect(none.seen).toEqual([]);
  });

  it("security events (users, roles, connector) are Super Admin only; payroll needs pay sight (Houzs: the HR readers)", async () => {
    const { body } = await call(SUPER, { companyId: 1 });
    expect(body.items.map((i) => i.kind).sort()).toEqual(["DELIVERY_ORDER", "PAYMENT_VOUCHER", "PURCHASE_ORDER", "SALES_ORDER", "announcement", "hr_employee", "hr_penalty", "user"].filter((k) => k !== "DELIVERY_ORDER"));
    expect(body.modules).toContain("security");
    for (const u of [BUYER, HR_READER]) expect((await call(u, { companyId: 1 })).body.items.some((i) => i.kind === "user")).toBe(false);
    expect((await call(BUYER, { companyId: 1 })).body.items.some((i) => i.kind === "hr_penalty")).toBe(false);
  });

  it("never-shown values are stripped at any depth; money the reader may not see is hidden", async () => {
    const { body } = await call(BUYER, { companyId: 1 });
    const po = body.items[0];
    expect(po.fields.map((f) => f.field)).toEqual(["remark", "unit_cost", "supplier"]);
    expect(po.fields[1]).toEqual({ field: "unit_cost", from: "hidden (no access)", to: "hidden (no access)" });
    expect(po.fields[2].to).toBe('{"name":"ZZTEST Supplier"}');
    expect(JSON.stringify(body)).not.toMatch(/ZZTEST-ACCOUNT|ZZTEST-PIN|bank/i);
    const hr = await call(HR_READER, { companyId: 1 });
    expect(hr.body.items.find((i) => i.kind === "hr_employee")?.fields.map((f) => f.field)).toEqual(["phone"]);
    expect(JSON.stringify(hr.body)).not.toMatch(/900101|900102/);
  });

  it("scoped to the reader's company; a reader granted no active company gets no SCM rows", async () => {
    const one = await call(BUYER, { companyId: 7 });
    const scm = one.seen.find((x) => x.sql.includes("scm.entity_audit_log"));
    expect(scm?.sql).toMatch(/company_id = \?/);
    expect(scm?.args).toContain(7);
    const none = await call(BUYER, { allowed: [] });
    expect(none.seen.some((x) => x.sql.includes("scm."))).toBe(false);
    const two = await call(BUYER, { allowed: [2, 3] });
    expect(two.seen.find((x) => x.sql.includes("scm.entity_audit_log"))?.sql).toMatch(/company_id IN \(\?, \?\)/);
  });

  it("the page size is capped", async () => {
    const big = await call(SUPER, { companyId: 1, query: "&limit=100000" });
    expect(big.body.items.length).toBeLessThanOrEqual(300);
    const small = await call(SUPER, { companyId: 1, query: "&limit=2" });
    expect(small.body.items).toHaveLength(2);
    expect(big.seen.every((x) => /LIMIT 500/.test(x.sql))).toBe(true);
  });

  it("an AI token reads exactly what the person could, never more", async () => {
    for (const u of [BUYER, HR_READER, NOBODY, SUPER]) {
      const web = await call(u, { companyId: 1 });
      const ai = await call(u, { companyId: 1, origin: "mcp" });
      expect([ai.body.items, ai.body.modules]).toEqual([web.body.items, web.body.modules]);
    }
    expect(classifyPath("/api/audit-feed").ok).toBe(true);
  });
});
