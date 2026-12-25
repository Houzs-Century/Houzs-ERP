import { noteWords } from "./mcp-chat-card";
import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import { proposeJob } from "./mcp-bulk";
import type { DocRead } from "./mcp-get-document";
import { WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";
import { confirmRouteAction, proposeRouteChange, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import type { PendingAction } from "./mcp-store";
import { alsoHappens, EFFECT_ROUTES } from "./mcp-also-happens";
import { handOff, NOTHING_SAVED, NOTHING_SAVED_HIGH } from "./mcp-chat-card";
import { actionPhrase, recordLabel } from "./mcp-headline";

const staff = (perms: string[]): AuthUser => ({ id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: perms, permissions_set: new Set(perms), page_access: {} }) as unknown as AuthUser;
const OPEN = WRITE_CATALOG.filter((r) => r.tier !== "never");
const keyOf = (r: CatalogRoute) => `${r.method} ${r.path}`;
const concrete = (path: string) => path.split("/").map((s) => (s.startsWith(":") ? (/\{([a-z]+)\|/.exec(s)?.[1] ?? "101") : s)).join("/");

const sample = (type: string): unknown => {
  const t = type.split("|").map((x) => x.trim()).find((x) => x !== "null") ?? "null";
  return t === "string" ? "ZZTEST" : t === "integer" || t === "number" ? 1 : t === "boolean" ? true : t === "object" ? {} : t === "array" ? [] : null;
};
const bodyFor = (r: CatalogRoute): Record<string, unknown> => {
  const need = [...(r.requireKeys ?? []), ...(r.mustHave ?? [])];
  const keys = need.length ? need : (r.body ?? []).filter((k) => !r.types?.[k]?.includes("array")).slice(0, 1);
  return { ...Object.fromEntries(keys.map((k) => [k, sample(r.types?.[k] ?? "string")])), ...(r.requireBody ?? {}) };
};

const PAGES: Partial<Record<string, { body: Record<string, unknown>; page: (v: number) => unknown; company?: string }>> = {
  "PUT /api/hr/late-days": {
    body: { employeeId: 12, workDate: "2026-12-03", lateMin: 0, reason: "ZZTEST" },
    page: (v) => ({ employees: [{ id: 12, name: "ZZTEST Person", empNo: "ZZTEST-12" }], days: [{ workDate: "2026-12-03", shiftStart: "09:00", clockIn: "09:24", punchLateMin: 24, lateMin: 25 - v, adjustment: null }], locked: false }),
  },
  "PATCH /api/scm/fabric-tracking/pos-sofa-tier": {
    company: "2990",
    body: { ids: ["f-1"], tier: "PRICE_4" },
    page: (v) => ({ fabrics: [{ id: "f-1", fabric_code: "ZZTEST-01", fabric_description: "ZZTEST Linen", sofa_price_tier: "PRICE_2", pos_sofa_price_tier: v === 1 ? null : "PRICE_3" }] }),
  },
  "PUT /api/hr/kpi/review": { body: { employeeId: 1, period: "2026-12", scores: [{ week: 1, metricId: "m", ratingX100: 300 }] }, page: (v) => ({ review: { scores: [{ week: 1, metricId: "m", ratingX100: v }] } }) },
  "PUT /api/scm/fabric-tier-addon/compartment-special": { body: { compartmentId: "c", tier2Delta: 3 }, page: (v) => [{ compartmentId: "c", tier2Delta: v }] },
  "PUT /api/scm/fabric-tier-addon/special": { body: { modelId: "c", tier2Delta: 3 }, page: (v) => [{ modelId: "c", tier2Delta: v }] },
  "PATCH /api/scm/hr/config": { body: { baseBps: 3 }, page: (v) => ({ config: { baseBps: v } }) },
  "PUT /api/scm/mrp-lead-times": { body: { category: "SOFA", leadDays: 3, warehouseId: null }, page: (v) => ({ leadTimes: { null: { SOFA: v } } }) },
  "DELETE /api/attendance/leave/:id": { body: {}, page: (v) => ({ mine: [{ id: 101, startDate: `2026-12-1${v}`, status: "PENDING" }] }) },
  "DELETE /api/project-forecast/:projectId/:line": { body: {}, page: (v) => ({ line_key: "rental", amount_sen: v, code: "ZZTEST-PROJ", name: "ZZTEST Fair" }) },
  "DELETE /api/scm/accounting/daily-bank/skips/:pvId": { body: {}, page: (v) => ({ ticked_by: "ZZTEST", ticked_at: `2026-12-1${v}`, pv_number: "ZZTEST-PV-1", payee_name: "ZZTEST", voucher_date: "2026-12-01", total_sen: 5000 }) },
  "DELETE /api/scm/sofa-combos/:id": { body: {}, page: (v) => ({ id: 101, base_model: "ZZTEST-9050", modules: ["1A"], prices_by_height: { "24": v } }) },
  "PATCH /api/meetings/rooms/:id": {
    body: { active: true, address: "", advanceDays: 90, bufferMin: 15, closures: [], color: "#0b8043", days: [1, 2], equipment: ["TV"], floor: "2", location: "HQ", maxHours: 4, name: "ZZTEST room", openFrom: 7, openTo: 23, seats: 14 },
    page: (v) => ({ rooms: [{ id: 101, active: true, address: "", advance_days: 90, buffer_min: 15, closures: [], color: "#0b8043", open_days: [1, 2], equipment: ["TV"], floor: "2", location: "HQ", max_hours: 4, name: "ZZTEST room", open_from: 7, open_to: 23, seats: v }] }),
  },
  "PUT /api/scm/mrp-supplier-lead-times": { body: { category: "SOFA", leadDays: 3, supplierId: "s" }, page: (v) => ({ leadTimes: { SOFA: v } }) },
};

const amendmentPage = (v: number) => ({ amendment: { id: "101", amendment_no: "ZZTEST-A1", so_doc_no: "ZZTEST-1", status: "REQUESTED", reason: `ZZTEST ${v}` }, lines: [] });
for (const doc of ["so", "po"]) PAGES[`PATCH /api/scm/${doc}-amendments/:id/reject`] = { body: { reason: "ZZTEST" }, page: amendmentPage };

const listPage = (l: NonNullable<CatalogRoute["inList"]>, stamp: string) => ({ [l.key]: [{ ...Object.fromEntries([...l.show, ...(l.text ?? [])].map((k) => [k, `ZZTEST ${stamp}`])), [l.id ?? "id"]: 101 }] });

const removalPage = (r: CatalogRoute, stamp: string): unknown => {
  const { page, list, key } = r.removes ?? {};
  const row = { id: 101, ...(key ? { [key]: 101 } : {}), name: "ZZTEST row", remark: stamp };
  if (page === undefined) return row;
  const within = (list ?? "").split(".").filter(Boolean);
  return within.reduceRight<unknown>((inner, part) => ({ version: 1, [part]: inner }), [row]);
};

type World = { user: AuthUser; stamp: string; missing: boolean; answer: () => Promise<{ status: number; body: unknown }>; on: boolean };
const calm: World = { user: staff(["*"]), stamp: "2026-12-16", missing: false, answer: async () => ({ status: 200, body: { ok: true } }), on: true };

function setup(r: CatalogRoute) {
  const w: World = { ...calm };
  const rows: PendingAction[] = [];
  const log = { writes: 0, sent: [] as { method: string; path: string; body: unknown; company: string | null }[], readFor: new Set<string | null>(), finished: [] as string[], audits: [] as string[] };
  const deps = (): RouteWriteDeps => ({
    user: w.user,
    read: async (_path, company): Promise<DocRead> => (log.readFor.add(company), w.missing ? { ok: false, status: 404, message: "not found", note: "404" } : { ok: true, status: 200, value: PAGES[keyOf(r)]?.page(w.stamp === calm.stamp ? 1 : 2) ?? (r.inList ? listPage(r.inList, w.stamp) : r.removes ? removalPage(r, w.stamp) : { id: 101, version: 1, updated_at: w.stamp }) }),
    switches: async () => ({ master: w.on, modules: Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: w.on, high: w.on }])) }),
    twin: async () => ({ state: "none" }),
    createPending: async (payload, summary) => {
      rows.push({ id: `zz${rows.length}`, kind: "route", payload, summary });
      return `zz${rows.length - 1}`;
    },
    finish: async (_id, outcome) => void log.finished.push(outcome),
    write: async (id, method, path, body, company) => {
      if (/#(lease|release)$/.test(id)) return { status: 200, body: { version: 2 } };
      log.writes++;
      log.sent.push({ method, path, body, company });
      return w.answer();
    },
    audit: async (e) => void log.audits.push(e.action),
    now: () => 0,
    approvalsUrl: () => "https://zztest.invalid",
  });
  return { w, rows, log, deps };
}

const ask = (h: ReturnType<typeof setup>, r: CatalogRoute, company = PAGES[keyOf(r)]?.company ?? "HOUZS") => proposeRouteChange(h.deps(), { method: r.method, path: concrete(r.path), body: PAGES[keyOf(r)]?.body ?? bodyFor(r), company, beforePath: null, title: null, ...((r.removes?.page ?? "").includes("{parent}") ? { parent: "101" } : {}) });
const approve = (h: ReturnType<typeof setup>) => confirmRouteAction(h.deps(), h.rows[0], "zz", true, "JVBERi0=", undefined, "1234");

const CODES: Record<string, RegExp> = {
  "an address": /\/api\//,
  "a method and a path": /\b(GET|POST|PUT|PATCH|DELETE) \//,
  "a status number": /\bHTTP \d/,
  "an empty code": /\b(null|undefined)\b|\[object/,
  "a computer time": /\d{4}-\d\d-\d\dT/,
  "a field key": /(?<![\w@.-])([a-z]+(_[a-z0-9]+)+|[a-z]+[A-Z][a-z0-9]\w*)\b/,
  "a permission key": /(?<![\w@.-])[a-z_]{3,}\.(read|write|manage|view|edit|approve|create|delete)\b/,
};
const typedByAPerson = (text: string): string => text.split("\n").filter((l) => !l.trimStart().startsWith("| ")).join("\n").replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/ZZTEST[-\w]*/g, "Z");
const codesIn = (text: string): string[] => Object.entries(CODES).flatMap(([what, re]) => typedByAPerson(text).split("\n").filter((l) => re.test(l)).map((l) => `${what}: ${l}`));

describe("every open action is put to the person in words", () => {
  it("card, result and refusal", async () => {
    const bad: string[] = [];
    let cards = 0;
    for (const r of OPEN) {
      const h = setup(r);
      const card = await ask(h, r);
      if (card.isError) {
        bad.push(...codesIn(handOff(card).text).map((l) => `${keyOf(r)} refused: ${l}`));
        continue;
      }
      cards++;
      const { summary } = JSON.parse(card.text) as { summary: string };
      const lines = summary.split("\n");
      expect([NOTHING_SAVED, NOTHING_SAVED_HIGH]).toContain(lines.at(-1));
      expect(lines.some((l) => l.startsWith("Company: "))).toBe(true);
      bad.push(...codesIn(summary).map((l) => `${keyOf(r)}: ${l}`));
      bad.push(...codesIn(handOff(await approve(h)).text).map((l) => `${keyOf(r)} done: ${l}`));
      const no = setup(r);
      await ask(no, r);
      no.w.answer = async () => ({ status: 409, body: { error: "already_closed" } });
      bad.push(...codesIn(handOff(await approve(no)).text).map((l) => `${keyOf(r)} not done: ${l}`));
    }
    expect(cards).toBeGreaterThan(700);
    expect(bad).toEqual([]);
  }, 300000);

  it("fields the AI named in its own way: the person hears that nothing changed, the AI gets the right names", () => {
    const out = handOff({ isError: true, note: "", text: "This route does not read start_date. Fields it takes: startDate, endDate." });
    expect(out.text).toBe("The AI sent start date in a form the ERP cannot read. Nothing was changed. The AI can correct it and ask again.");
    expect(out.assistant).toContain("Fields it takes: startDate, endDate.");
  });

  it("a job reads step by step in the same words", async () => {
    const two = OPEN.filter((r) => keyOf(r) === "PATCH /api/scm/mfg-sales-orders/:docNo" || keyOf(r) === "PATCH /api/scm/mfg-sales-orders/:docNo/status");
    const h = setup(two[0]);
    const out = await proposeJob(h.deps(), { steps: two.map((r, i) => ({ method: r.method, path: concrete(r.path).replace("101", `10${i + 1}`), body: bodyFor(r) })) }, "HOUZS", proposeRouteChange);
    expect(out.isError ? out.text : "").toBe("");
    const { summary } = JSON.parse(out.text) as { summary: string };
    expect(summary).toContain("Step 1: Change sales order");
    expect(summary).toContain("Step 2: Change the status of sales order");
    expect(summary.split("\n").at(-1)).toBe(NOTHING_SAVED_HIGH);
    expect(codesIn(summary)).toEqual([]);
  });

  it("names the record by number and name, an id only when it has neither", () => {
    expect(recordLabel({ salesOrder: { doc_no: "SO-1", debtor_name: "Tan" } }, {}, { docNo: "SO-1" })).toBe("SO-1 (Tan)");
    expect(recordLabel(null, {}, { id: "8b1f0c2e-1111-2222-3333-444455556666" })).toBe("ID ending 556666");
    expect(actionPhrase("POST", "/api/scm/mfg-sales-orders/:docNo/payments", "SO-1")).toBe("Add a payment to sales order SO-1");
  });

  it("says what else happens only when this change causes it", () => {
    const so = "PATCH /api/scm/mfg-sales-orders/:docNo/status";
    expect(alsoHappens(so, { status: "CANCELLED" }, "CONFIRMED")).toHaveLength(2);
    expect(alsoHappens(so, { status: "CANCELLED" }, "DRAFT")).toHaveLength(1);
    expect(alsoHappens(so, { status: "CANCELLED" }, "CANCELLED")).toEqual([]);
    expect(alsoHappens("PATCH /api/scm/delivery-orders-mfg/:id/status", { status: "LOADED" }, "DRAFT")[0]).toBe("The goods leave stock.");
    expect(alsoHappens("PATCH /api/scm/delivery-orders-mfg/:id/status", { status: "DISPATCHED" }, "LOADED")).toEqual([]);
    expect(alsoHappens("PATCH /api/scm/grns/:id/cancel", {}, "DRAFT")).toEqual([]);
    const open = new Set(OPEN.map(keyOf));
    expect(EFFECT_ROUTES.filter((k) => !open.has(k))).toEqual([]);
  });

  it("the same work through another door says the same thing", () => {
    const same = [
      ["POST /api/scm/delivery-orders-mfg", "POST /api/scm/delivery-orders-mfg/from-sos"],
      ["POST /api/scm/grns", "POST /api/scm/grns/from-pos", "POST /api/scm/grns/from-po-items"],
      ["POST /api/scm/sales-invoices", "POST /api/scm/sales-invoices/from-dos"],
      ["POST /api/scm/purchase-returns", "POST /api/scm/purchase-returns/from-grn", "POST /api/scm/purchase-returns/from-grns"],
      ["POST /api/scm/delivery-returns", "POST /api/scm/delivery-returns/from-do", "POST /api/scm/delivery-returns/from-dos"],
      ["POST /api/scm/purchase-consignment-returns", "POST /api/scm/purchase-consignment-returns/from-pc-receive", "POST /api/scm/purchase-consignment-returns/from-pc-receives"],
    ];
    for (const [first, ...rest] of same) {
      expect(alsoHappens(first, {}, ""), first).not.toEqual([]);
      for (const other of rest) expect(alsoHappens(other, {}, ""), other).toEqual(alsoHappens(first, {}, ""));
    }
    for (const key of ["POST /api/scm/delivery-orders-mfg/from-sos", "POST /api/scm/grns", "POST /api/scm/sales-invoices"]) expect(alsoHappens(key, { asDraft: true }, ""), `${key} as a draft`).toEqual([]);
  });

  it("approving a cancellation says the order is not cancelled by it", () => {
    expect(alsoHappens("POST /api/scm/mfg-sales-orders/:docNo/cancel-request/approve", {}, "")[0]).toMatch(/not cancelled by it/);
    expect(alsoHappens("POST /api/scm/mfg-sales-orders/:docNo/cancel-request", {}, "CONFIRMED")[0]).toMatch(/not cancelled yet/);
  });

  it("a delivery marked delivered through the AI says the customer gets no WhatsApp", () => {
    expect(alsoHappens("PATCH /api/scm/delivery-orders-mfg/:id/status", { status: "DELIVERED" }, "DISPATCHED").join(" ")).toMatch(/does not get the automatic thank-you WhatsApp/);
  });

  it("a repair return moves the goods to the repair warehouse, any other return takes them out of stock", () => {
    expect(alsoHappens("POST /api/scm/purchase-returns", { kind: "REPAIR" }, "")[0]).toMatch(/repair warehouse/);
    expect(alsoHappens("POST /api/scm/purchase-returns", {}, "")[0]).toMatch(/leave stock/);
  });

  it("a sales invoice taken out of draft or out of cancelled says what it does to the customer's credit", () => {
    const si = "PATCH /api/scm/sales-invoices/:id/status";
    expect(alsoHappens(si, { status: "SENT" }, "DRAFT").join(" ")).toMatch(/credit with us, it is used/);
    expect(alsoHappens(si, { status: "SENT" }, "CANCELLED").join(" ")).toMatch(/credit given when it was cancelled is taken back/);
    expect(alsoHappens(si, { status: "CANCELLED" }, "DRAFT")).toEqual([]);
  });
});

it("a heading with nothing under it is left out", () => {
  expect(noteWords(["What you decide on, as the ERP holds it now:", "version: 1", "updated_at: 2026-12-16"])).toEqual([]);
  expect(noteWords(["What you decide on, as the ERP holds it now:", "status: DRAFT"])).toHaveLength(2);
});
