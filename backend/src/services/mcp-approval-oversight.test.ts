import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import { everyoneApprovals, isSuperAdmin, STOP_NOTE_PREFIX, stopOthers, stripNeverShownView, type StopDeps } from "./mcp-approval-oversight";
import type { ApprovalView } from "./mcp-approvals";

type Row = Record<string, unknown>;
const NOW = Date.parse("2026-12-17T02:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const user = (id: number, perms: string[]): AuthUser => ({ id, name: `ZZTEST ${id}`, permissions_set: new Set(perms), page_access: {} }) as unknown as AuthUser;
const ADMIN = user(1, ["*"]);

const payload = (extra: Row = {}) =>
  JSON.stringify({
    method: "PATCH",
    path: "/api/scm/mfg-sales-orders/9",
    tier: "high",
    module: "sales-orders",
    company: "HOUZS",
    fingerprint: { remark: JSON.stringify("ZZTEST was"), bank_account_no: JSON.stringify("1234") },
    body: { remark: "ZZTEST now", bank_account_no: "5678" },
    summary: "Edit ZZTEST-SO-9\nCompany: HOUZS\nBank Account No: 5678\nChanges:\n- remark: x -> y",
    ...extra,
  });
const row = (id: string, user_id: number, over: Row = {}): Row => ({ id, user_id, kind: "route", payload_json: payload(), summary: "Edit ZZTEST-SO-9", created_at: iso(NOW - 3600_000), expires_at: iso(NOW + 3600_000), used_at: null, outcome: "awaiting_approval", outcome_note: null, ...over });

function fakeDb(actions: Row[], decisions: Row[] = []) {
  const seen: string[] = [];
  return {
    seen,
    prepare(sql: string) {
      const q = sql.replace(/\s+/g, " ").trim();
      let a: unknown[] = [];
      const st = {
        bind(...x: unknown[]) {
          a = x;
          return st;
        },
        async all<T>() {
          seen.push(q);
          if (q.includes("FROM mcp_pending_actions")) return { results: actions.filter((r) => String(r.created_at) > String(a[0])) as T[] };
          if (q.includes("FROM mcp_delegated_decisions")) return { results: decisions as T[] };
          throw new Error(q);
        },
        async first<T>() {
          seen.push(q);
          if (q.startsWith("UPDATE mcp_pending_actions")) {
            const r = actions.find((x) => x.id === a[2] && x.user_id !== a[3] && x.used_at === null && x.outcome === "awaiting_approval" && String(x.expires_at) > String(a[4]));
            if (!r) return null as T;
            Object.assign(r, { used_at: a[0], outcome: "rejected", outcome_note: a[1] });
            return { user_id: r.user_id, summary: r.summary, payload_json: r.payload_json } as T;
          }
          throw new Error(q);
        },
      };
      return st;
    },
  };
}
const asDb = (d: ReturnType<typeof fakeDb>) => d as unknown as StopDeps["db"];

describe("Everyone view (Super Admin)", () => {
  it("Super Admin is the `*` holder only", () => {
    expect(isSuperAdmin(ADMIN)).toBe(true);
    expect(isSuperAdmin(user(2, ["ai_connector.manage", "hr.payroll.approve"]))).toBe(false);
    expect(isSuperAdmin(null)).toBe(false);
  });

  it("lists every person's high-risk changes of the last 7 days with who decided; bank is never shown", async () => {
    const db = fakeDb(
      [
        row("mcpx_wait", 41),
        row("mcpx_own", 41, { used_at: iso(NOW - 60_000), outcome: "done" }),
        row("mcpx_dlg", 41, { used_at: iso(NOW - 60_000), outcome: "done" }),
        row("mcpx_stop", 42, { used_at: iso(NOW - 60_000), outcome: "rejected", outcome_note: `${STOP_NOTE_PREFIX} 1` }),
        row("mcpx_normal", 41, { payload_json: payload({ tier: "normal" }) }),
        row("mcpx_old", 41, { created_at: iso(NOW - 8 * 86_400_000) }),
      ],
      [{ action_id: "mcpx_dlg", delegate_id: 7 }],
    );
    const rows = await everyoneApprovals(asDb(db), async (id) => `ZZTEST P${id}`, NOW);
    expect(rows.map((r) => [r.id, r.ownerName, r.state, r.decidedAs, r.decidedBy])).toEqual([
      ["mcpx_wait", "ZZTEST P41", "waiting", "", ""],
      ["mcpx_own", "ZZTEST P41", "done", "person", "ZZTEST P41"],
      ["mcpx_dlg", "ZZTEST P41", "done", "stand-in", "ZZTEST P7"],
      ["mcpx_stop", "ZZTEST P42", "rejected", "super-admin", "ZZTEST P1"],
    ]);
    for (const r of rows) {
      expect(r.pairs.map((p) => p.field)).toEqual(["remark"]);
      expect(JSON.stringify(r)).not.toMatch(/5678|1234/);
    }
  });

  it("stripNeverShownView drops IC / bank / passport pairs and lines", () => {
    const v = { pairs: [{ field: "ic_no", before: "1", after: "2" }, { field: "Passport", before: "", after: "A1" }, { field: "qty", before: "1", after: "2" }, { field: "cashier", before: "(new record)", after: JSON.stringify({ name: "ZZTEST", pin: "1234" }) }], lines: ["NRIC: 9", "Company: HOUZS", 'Supplier: {"name":"ZZ","acc_no":"5"}'] } as unknown as ApprovalView;
    const out = stripNeverShownView(v);
    expect(out.pairs.map((p) => p.field)).toEqual(["qty", "cashier"]);
    expect(out.pairs[1].after).toBe('{"name":"ZZTEST"}');
    expect(out.lines).toEqual(["Company: HOUZS", "hidden (no access)"]);
  });
});

describe("Stop someone else's waiting change", () => {
  const deps = (db: ReturnType<typeof fakeDb>) => {
    const audits: Row[] = [];
    const notices: Row[] = [];
    const d: StopDeps = {
      db: asDb(db),
      audit: async (e) => void audits.push(e),
      notify: async (ownerId, title, body) => void notices.push({ ownerId, title, body }),
    };
    return { d, audits, notices };
  };

  it("rejects it (nothing runs, row kept), audits both people and tells the owner", async () => {
    const actions = [row("mcpx_a", 41)];
    const db = fakeDb(actions);
    const { d, audits, notices } = deps(db);
    expect(await stopOthers(d, ADMIN, "mcpx_a", NOW)).toEqual({ ok: true, ownerId: 41 });
    expect(actions[0]).toMatchObject({ outcome: "rejected", outcome_note: `${STOP_NOTE_PREFIX} 1` });
    expect(actions[0].payload_json).toBe(payload());
    expect(audits[0]).toMatchObject({ entityId: "mcpx_a", meta: { ownerId: 41, stoppedBy: 1 } });
    expect(notices[0]).toMatchObject({ ownerId: 41, title: "Your AI change was stopped: Edit ZZTEST-SO-9" });
  });

  it("names the change by its first line on the card, never by an address", async () => {
    const plain = { path: "/api/scm/warehouse/racks/8c0e4a52-0000-4000-8000-000000000001", module: "warehouse", body: { status: "INACTIVE" }, summary: "PATCH /api/scm/warehouse/racks/8c0e4a52-0000-4000-8000-000000000001" };
    const db = fakeDb([row("mcpx_a", 41, { payload_json: payload(plain), summary: plain.summary })]);
    const { d, audits, notices } = deps(db);
    await stopOthers(d, ADMIN, "mcpx_a", NOW);
    expect(notices[0].title).toMatch(/^Your AI change was stopped: [A-Z]/);
    expect(`${notices[0].title} ${audits[0].summary}`).not.toMatch(/PATCH|\/api\//);
  });

  it("not a Super Admin, own change, already decided, expired or a bad id: refused, nothing written", async () => {
    const actions = [row("mcpx_mine", 1), row("mcpx_done", 41, { used_at: iso(NOW), outcome: "done" }), row("mcpx_exp", 41, { expires_at: iso(NOW - 1) }), row("mcpx_a", 41)];
    const db = fakeDb(actions);
    const { d, audits, notices } = deps(db);
    expect(await stopOthers(d, user(2, ["ai_connector.manage"]), "mcpx_a", NOW)).toMatchObject({ ok: false, status: 403 });
    expect(await stopOthers(d, ADMIN, "x'; --", NOW)).toMatchObject({ ok: false, status: 400 });
    for (const id of ["mcpx_mine", "mcpx_done", "mcpx_exp"]) expect(await stopOthers(d, ADMIN, id, NOW)).toMatchObject({ ok: false, status: 404 });
    expect(actions[3].outcome).toBe("awaiting_approval");
    expect(audits).toEqual([]);
    expect(notices).toEqual([]);
  });

  it("the service has no approve path for someone else's change", async () => {
    const mod = await import("./mcp-approval-oversight");
    expect(Object.keys(mod).filter((k) => /approve|decide|run/i.test(k) && k !== "everyoneApprovals")).toEqual([]);
  });
});
