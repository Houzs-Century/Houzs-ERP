import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { Env } from "../types";
import type { AuthUser } from "./auth";
import { myAlertsAnswer, myAlertsWith, visibleFor } from "./mcp-alerts-run";
import type { AlertItem } from "./mcp-alerts";
import type { SlotDeps } from "./mcp-tool-slots";
import type { ReadIn } from "./mcp-proactive-run";
import { alertsRoutes, ALERTS_RUN_HEADER } from "../routes/mcpAdmin-alerts";

type Row = Record<string, unknown>;

const item = (o: Partial<AlertItem> = {}): AlertItem => ({ type: "so_overdue", id: "ZZTEST-SO-1", companyId: 1, ref: "ZZTEST-SO-1", status: "CONFIRMED@2026-12-01", party: "ZZTEST Customer", days: 5, detail: "d", api: "/api/scm/mfg-sales-orders/ZZTEST-SO-1", page: "/scm/sales-orders/ZZTEST-SO-1", to: [7], ...o });
const ok = { ok: true as const, status: 200, value: {} };
const no = { ok: false as const, status: 404, message: "not found", note: "", target: "" };
const OUT = { text: "", isError: false, status: 200, note: "", target: "" };

describe("visibleFor (as the person)", () => {
  it("drops another company's documents without reading them, and any document that does not read as the person", async () => {
    const reads: string[] = [];
    const read: ReadIn = async (p, _q, company) => {
      reads.push(`${p}@${company}`);
      return p.endsWith("HIDDEN") ? no : { ...ok, removed: [], target: p };
    };
    const items = [item(), item({ id: "B", api: "/x/B", companyId: 2 }), item({ id: "C", api: "/x/HIDDEN" }), item({ id: "D", api: "/x/D" })];
    const r = await visibleFor(7, items, 1, new Map([[7, new Set([1])]]), read);
    expect(r.send.map((i) => i.id)).toEqual(["ZZTEST-SO-1"]);
    expect(r).toMatchObject({ deferred: 1, hidden: 2 });
    expect(reads).toEqual(["/api/scm/mfg-sales-orders/ZZTEST-SO-1@1", "/x/HIDDEN@1", "/x/D@1"]);
  });
});

function fakeQ(tables: { switches: Row[]; so?: Row[]; companies?: Row[]; grants?: Row[] }) {
  const seen: { text: string; params: unknown[] }[] = [];
  const q = async (text: string, params: unknown[]): Promise<Row[]> => {
    seen.push({ text, params });
    if (text.includes("FROM mcp_alert_types")) return tables.switches;
    if (text.includes("FROM companies")) return tables.companies ?? [{ id: 1, code: "HOUZS" }];
    if (text.includes("FROM user_companies")) return tables.grants ?? [];
    if (text.includes("scm.mfg_sales_orders")) return tables.so ?? [];
    return [];
  };
  return { q, seen };
}

const deps = (read: SlotDeps["read"]) => ({ user: { id: 7 } as AuthUser, company: null, origin: "https://erp.example", today: "2026-12-17", now: Date.parse("2026-12-17T02:00:00Z"), read });

describe("my_alerts", () => {
  it("says so when every type is off, without reading any document", async () => {
    const { q, seen } = fakeQ({ switches: [] });
    const out = JSON.parse((await myAlertsWith(q, deps(async () => ok))).text);
    expect(out.alerts).toEqual([]);
    expect(seen.some((s) => s.text.includes("mfg_sales_orders"))).toBe(false);
  });

  it("narrows the SQL to the person and the company, and shows only what reads as them, without money", async () => {
    const { q, seen } = fakeQ({
      switches: [{ alert_type: "so_overdue", enabled: true }],
      so: [
        { doc_no: "ZZTEST-SO-1", company_id: 1, status: "CONFIRMED", debtor_name: "ZZTEST A", due: "2026-12-10", user_id: 7 },
        { doc_no: "ZZTEST-SO-2", company_id: 1, status: "CONFIRMED", debtor_name: "ZZTEST B", due: "2026-12-12", user_id: 7 },
      ],
    });
    const read = async (p: string) => (p.endsWith("SO-2") ? no : ok);
    const out = JSON.parse((await myAlertsWith(q, deps(read as SlotDeps["read"]))).text);
    expect(out.count).toBe(1);
    expect(out.alerts[0]).toMatchObject({ type: "so_overdue", url: "https://erp.example/scm/sales-orders/ZZTEST-SO-1", notified: false });
    expect(JSON.stringify(out)).not.toMatch(/total|_sen|RM /);
    const so = seen.find((s) => s.text.includes("mfg_sales_orders"));
    expect(so?.text).toContain("st.user_id = ?");
    expect(so?.text).toContain("o.company_id = ?");
    expect(so?.params.slice(-2)).toEqual([7, 1]);
  });

  it("with no company, goes through every company the person works in (grants), never one they do not", async () => {
    const { q, seen } = fakeQ({
      switches: [{ alert_type: "so_overdue", enabled: true }],
      companies: [{ id: 1, code: "HOUZS" }, { id: 2, code: "2990" }, { id: 3, code: "OTHER" }],
      grants: [{ user_id: 7, company_id: 1 }, { user_id: 7, company_id: 2 }],
    });
    const out = JSON.parse((await myAlertsWith(q, deps(async () => ok))).text);
    expect(out.companies.map((c: { company: string }) => c.company)).toEqual(["HOUZS", "2990"]);
    const soParams = seen.filter((s) => s.text.includes("mfg_sales_orders")).map((s) => s.params.slice(-2));
    expect(soParams).toEqual([[7, 1], [7, 2]]);
  });

  it("is unavailable until the connector offers the read-only SQL hook, and numbers placeholders when it does", async () => {
    const base = { ...deps(async () => ok), propose: async () => OUT, proposeUpload: async () => OUT } as SlotDeps;
    expect((await myAlertsAnswer(base)).isError).toBe(true);
    const texts: string[] = [];
    await myAlertsAnswer({ ...base, sqlRead: async (t: string) => (texts.push(t), []) });
    expect(texts[0]).not.toContain("?");
  });
});

describe("alerts routes", () => {
  const env = (secret: string | undefined) => ({ DB: {} as Env["DB"], MCP_ALERTS_RUN_SECRET: secret }) as unknown as Env;
  const app = (admin: boolean | "manage", origin: string | undefined) => {
    const a = new Hono<{ Bindings: Env }>();
    a.use("*", async (c, next) => {
      c.set("user", { id: 7, name: "ZZTEST", permissions_set: new Set(admin === true ? ["*"] : admin ? ["ai_connector.manage"] : []), permissions: admin === true ? ["*"] : admin ? ["ai_connector.manage"] : [] } as unknown as AuthUser);
      if (origin) c.set("sessionOrigin", origin);
      await next();
    });
    a.route("/", alertsRoutes);
    return a;
  };
  const run = (a: Hono<{ Bindings: Env }>, e: Env, secret: string | null) => a.request("/admin/alerts/run?dryRun=1", { method: "POST", headers: secret ? { [ALERTS_RUN_HEADER]: secret } : {} }, e);

  it("refuses a non-admin, an AI Connector token, a missing secret set-up and a wrong secret", async () => {
    expect((await run(app(false, undefined), env("0123456789abcdef0123"), "0123456789abcdef0123")).status).toBe(403);
    expect((await run(app("manage", undefined), env("0123456789abcdef0123"), "0123456789abcdef0123")).status).toBe(403);
    expect((await run(app(true, "mcp"), env("0123456789abcdef0123"), "0123456789abcdef0123")).status).toBe(403);
    expect((await run(app(true, undefined), env(undefined), "x")).status).toBe(503);
    expect((await run(app(true, undefined), env("0123456789abcdef0123"), "0123456789abcdef0124")).status).toBe(403);
    expect((await run(app(true, undefined), env("0123456789abcdef0123"), null)).status).toBe(403);
  });

  it("only the admin switches a type for the company, and nobody through the AI", async () => {
    const put = (a: Hono<{ Bindings: Env }>) => a.request("/admin/alerts", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "po_late", on: true }) }, env(undefined));
    expect((await put(app(false, undefined))).status).toBe(403);
    expect((await put(app("manage", undefined))).status).toBe(403);
    expect((await put(app(true, "mcp"))).status).toBe(403);
    const me = await app(false, "mcp").request("/me/alerts", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "po_late", on: false }) }, env(undefined));
    expect(me.status).toBe(403);
  });
});
