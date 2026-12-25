import { fieldText } from "../../../shared/src/lib/ai-approval-words";
import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import { proposeBulkChange, proposeJob, runBulkChange } from "./mcp-bulk";
import type { BulkRowResult, BulkRun } from "./mcp-bulk-store";
import type { DocRead } from "./mcp-get-document";
import { WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";
import { confirmRouteAction, gatesPass, needsErpApproval, proposeRouteChange, WRITE_MODULES, type RouteOut, type RouteWriteDeps } from "./mcp-route-writes";
import type { PendingAction } from "./mcp-store";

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

const PAGES: Partial<Record<string, { body: Record<string, unknown>; page: (v: number) => unknown }>> = {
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

/** A list page holding the one row the action is about. */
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

const ask = (h: ReturnType<typeof setup>, r: CatalogRoute, company = "HOUZS") => proposeRouteChange(h.deps(), { method: r.method, path: concrete(r.path), body: PAGES[keyOf(r)]?.body ?? bodyFor(r), company, beforePath: null, title: null, ...((r.removes?.page ?? "").includes("{parent}") ? { parent: "101" } : {}) });
const approve = (h: ReturnType<typeof setup>) => confirmRouteAction(h.deps(), h.rows[0], "zz", true, "JVBERi0=", undefined, "1234");

type Fault = { name: string; when: (r: CatalogRoute, row: PendingAction) => boolean; set: (w: World) => void; writes: 0 | 1; says: RegExp };
const reads = (_r: CatalogRoute, row: PendingAction) => !!row.payload.fingerprint || typeof row.payload.removalPin === "string";
const always = () => true;
const FAULTS: Fault[] = [
  { name: "the record changed in between", when: reads, set: (w) => (w.stamp = "2026-12-17"), writes: 0, says: /changed|moved|no longer/ },
  { name: "the record is gone, or in another company", when: reads, set: (w) => (w.missing = true), writes: 0, says: /could not|not done/i },
  { name: "the person lost the permission", when: (r) => !gatesPass(staff([]), r.gates, r.method).ok, set: (w) => (w.user = staff([])), writes: 0, says: /^Not done: this change needs/ },
  { name: "the module was switched off", when: always, set: (w) => (w.on = false), writes: 0, says: /switched off/ },
  { name: "the ERP says wrong state", when: always, set: (w) => (w.answer = async () => ({ status: 409, body: { error: "already_closed" } })), writes: 1, says: /^Not done: .*already closed/ },
  { name: "the ERP says no permission", when: always, set: (w) => (w.answer = async () => ({ status: 403, body: { error: "forbidden" } })), writes: 1, says: /^Not done: .*may not/ },
  { name: "the ERP says a field is missing", when: always, set: (w) => (w.answer = async () => ({ status: 400, body: { error: "field_required" } })), writes: 1, says: /^Not done: .*field required/ },
  { name: "the ERP answers 200 but refuses", when: always, set: (w) => (w.answer = async () => ({ status: 200, body: { ok: false, error: "nope" } })), writes: 1, says: /^Not done/ },
  { name: "the ERP breaks after sending", when: always, set: (w) => (w.answer = async () => ({ status: 500, body: null })), writes: 1, says: /not known/i },
  { name: "no answer comes back", when: always, set: (w) => (w.answer = () => Promise.reject(new Error("zz"))), writes: 1, says: /not known/i },
];

const tally: Record<string, number> = {};
const count = (k: string) => (tally[k] = (tally[k] ?? 0) + 1);

describe("every action the AI may propose, once and with ten faults played back by a stand-in ERP", () => {
  it.each(OPEN.map((r) => [keyOf(r), r] as const))("%s", async (key, r) => {
    const first = setup(r);
    const card = await ask(first, r);
    expect(first.log.writes, "a proposal writes nothing").toBe(0);
    if (card.isError) {
      count(`no card: ${card.note}`);
      return;
    }
    expect(first.rows).toHaveLength(1);
    const text = (JSON.parse(card.text) as { summary: string }).summary;
    expect(text, "the card has no broken words").not.toMatch(/undefined|\[object |NaN/);
    expect(text).toContain("Company: HOUZS");
    if (needsErpApproval(first.rows[0])) {
      const early = await confirmRouteAction(first.deps(), first.rows[0], "zz", false);
      expect([early.isError, first.log.writes], "high-risk never runs from the chat").toEqual([true, 0]);
      count("high-risk from the chat");
    }
    const good = setup(r);
    await ask(good, r);
    const ran: RouteOut = await approve(good);
    expect([ran.isError, good.log.writes, good.log.finished, good.log.audits], ran.text).toEqual([false, 1, ["done"], ["ai_connector.write"]]);
    const wanted = PAGES[key]?.body ?? bodyFor(r);
    const [sent] = good.log.sent;
    expect([sent.method, sent.path.split("?")[0], sent.company], "sent where the card said").toEqual([r.method, concrete(r.path), "HOUZS"]);
    if (!r.removes) expect(sent.body, "sent what was asked, with nothing lost").toMatchObject(wanted);
    expect([[], ["HOUZS"]], "read in the card's company only").toContainEqual([...good.log.readFor]);
    const unseen = r.review && !r.reviewShows ? [] : Object.keys(wanted).filter((k) => !text.includes(fieldText(k)) && !text.includes(r.plainKeys?.[k] ?? fieldText(k)));
    expect(unseen, "every field sent is on the card").toEqual([]);
    count("goes through");
    for (const f of FAULTS) {
      const h = setup(r);
      await ask(h, r);
      if (!f.when(r, h.rows[0])) continue;
      f.set(h.w);
      const out = await approve(h);
      expect([out.isError, h.log.writes, h.log.finished], `${key}: ${f.name}: ${out.text}`).toEqual([true, f.writes, ["failed"]]);
      expect(out.text, f.name).toMatch(f.says);
      expect(out.text, f.name).not.toMatch(/^Done|undefined/);
      expect(h.log.audits).toHaveLength(1);
      count(f.name);
    }
  });
});

function memoryRun(): BulkRun {
  const saved = new Map<number, BulkRowResult>();
  return {
    sliceMs: 60_000,
    rows: async () => [...saved.values()].sort((a, b) => a.row - b.row),
    open: async () => true,
    start: async (_id, row, _total, record) => {
      if (saved.has(row)) return false;
      saved.set(row, { row, record, ok: false, status: 0, text: "", state: "uncertain", at: new Date(0).toISOString() });
      return true;
    },
    save: async (_id, r) => void saved.set(r.row, r),
  };
}

const STEP_THREE: { name: string; answer: World["answer"]; done: string; says: RegExp }[] = [
  { name: "is refused", answer: async () => ({ status: 409, body: { error: "already_closed" } }), done: "1, 2", says: /Did not go through: step 3 .*already closed/ },
  { name: "breaks after sending", answer: async () => ({ status: 500, body: null }), done: "1, 2", says: /not known|may or may not/ },
  { name: "gets no answer", answer: () => Promise.reject(new Error("zz")), done: "1, 2", says: /not known|may or may not/ },
];

const inJobs = OPEN.filter((r) => r.path.includes(":") && !r.removes && !r.soLease && !r.typed && !r.attachPdf && r.before && !PAGES[keyOf(r)]);
const EIGHTS = Array.from({ length: Math.floor(inJobs.length / 8) }, (_, i) => inJobs.slice(i * 8, i * 8 + 8));

describe("a job of eight steps where step three does not go through", () => {
  it.each(EIGHTS.map((g) => [keyOf(g[0]), g] as const))("starting at %s", async (_k, group) => {
    const usable: CatalogRoute[] = [];
    for (const r of group) if (!(await ask(setup(r), r)).isError) usable.push(r);
    const steps = Array.from({ length: 8 }, (_, i) => usable[i % usable.length]).map((r, i) => ({ method: r.method, path: concrete(r.path).replace(/101/g, `10${i}`), body: bodyFor(r) }));
    for (const f of STEP_THREE) {
      const h = setup(usable[0]);
      const made = await proposeJob(h.deps(), { title: "ZZTEST", steps }, "HOUZS", proposeRouteChange);
      if (made.isError) {
        count(`no job card: ${made.note}`);
        continue;
      }
      let sent = 0;
      h.w.answer = () => (++sent === 3 ? f.answer() : Promise.resolve({ status: 200, body: { ok: true } }));
      const out = await runBulkChange({ ...h.deps(), bulk: memoryRun() }, h.rows.at(-1)!, "zz", true, confirmRouteAction);
      expect(sent, out.text).toBe(3);
      expect(out.text).toContain("Partly done: 2 of 8 steps went through");
      expect(out.text).toContain(`Done and NOT rolled back: steps ${f.done}.`);
      expect(out.text).toContain("Not attempted: steps 4, 5, 6, 7, 8.");
      expect(out.text).toMatch(f.says);
      if (f.name !== "is refused") expect(out.text, "not known is not called refused").not.toContain("Did not go through: step 3");
      count(`job: step 3 ${f.name}`);
    }
  });
});

const WORDS: Record<string, unknown> = {
  "/api/scm/drivers": { drivers: [{ id: "d1", name: "ZZ Driver" }] },
  "/api/scm/helpers": { helpers: [{ id: "h1", name: "ZZ Helper One" }, { id: "h2", name: "ZZ Helper Two" }] },
  "/api/scm/lorries": { lorries: [{ id: "l1", plate: "ZZT 1" }] },
};
const DO = (n: number) => `/api/scm/delivery-orders-mfg/zz${n}`;
const SO = "/api/scm/mfg-sales-orders/ZZ-SO-1";
type Step = { method: string; path: string; body: Record<string, unknown> };
type Situation = { role: string; what: string; how: "bulk" | "one" | "refused"; steps: Step[]; shows: string[] };
const eight = [1, 2, 3, 4, 5, 6, 7, 8];
const SITUATIONS: Situation[] = [
  { role: "Logistics", what: "the same two helpers on eight delivery orders", how: "bulk", steps: eight.map((n) => ({ method: "PUT", path: `${DO(n)}/crew`, body: { helper1Id: "h1", helper2Id: "h2" } })), shows: ["ZZ Helper One", "ZZ Helper Two"] },
  { role: "Logistics", what: "lorry and driver on eight delivery orders", how: "bulk", steps: eight.map((n) => ({ method: "PUT", path: `${DO(n)}/crew`, body: { lorryId: "l1", driver1Id: "d1" } })), shows: ["ZZT 1", "ZZ Driver"] },
  { role: "Logistics", what: "clearing the crew of a delivery order", how: "one", steps: [{ method: "PUT", path: `${DO(1)}/crew`, body: { helper1Id: null, helper2Id: null } }], shows: ["Helper 1", "(empty)"] },
  { role: "Logistics", what: "the new date on many orders", how: "bulk", steps: eight.map((n) => ({ method: "PATCH", path: `/api/scm/delivery-planning/so/ZZ-SO-${n}/fields`, body: { amendedDeliveryDate: "2026-12-30", deliveryMessageStatus: "CONFIRMED" } })), shows: ["Amended delivery date", "2026/12/30"] },
  { role: "Sales", what: "customer address still to be confirmed", how: "one", steps: [{ method: "PATCH", path: SO, body: { address1: "tbc" } }], shows: ["Address 1", "tbc"] },
  { role: "Sales", what: "two actions on one order in one card (each needs its own)", how: "refused", steps: [{ method: "POST", path: `${SO}/fair`, body: { projectId: 7 } }, { method: "PATCH", path: `${SO}/status`, body: { status: "IN_PRODUCTION" } }], shows: ["One step per record"] },
  { role: "Sales", what: "a customer payment without its slip", how: "refused", steps: [{ method: "POST", path: `${SO}/payments`, body: { amountSen: 10000, method: "CASH" } }], shows: ["payment slip"] },
  { role: "Purchasing", what: "one more line on a submitted purchase order", how: "one", steps: [{ method: "POST", path: "/api/scm/mfg-purchase-orders/zzpo/items", body: { itemCode: "ZZ-A", qty: 2, unitPriceSen: 12500 } }], shows: ["ZZ-A", "unitPriceSen"] },
  { role: "Accounts", what: "paying account on a draft voucher", how: "one", steps: [{ method: "PATCH", path: "/api/scm/payment-vouchers/zzpv", body: { notes: "ZZTEST" } }], shows: ["send it to your approval list"] },
  { role: "Accounts", what: "posting a voucher", how: "one", steps: [{ method: "POST", path: "/api/scm/payment-vouchers/zzpv/post", body: {} }], shows: ["send it to your approval list"] },
];

describe("ten everyday jobs, with their real field names", () => {
  it.each(SITUATIONS.map((x) => [`${x.role}: ${x.what}`, x] as const))("%s", async (_k, x) => {
    const h = setup(OPEN[0]);
    const deps = h.deps();
    const read = deps.read;
    deps.read = async (path, company) => {
      const named = WORDS[path.split("?")[0]];
      return named ? { ok: true, status: 200, value: named } : read(path, company);
    };
    const args = { title: null, company: "HOUZS" };
    const made = x.how === "bulk" ? await proposeBulkChange(deps, { ...args, changes: x.steps }, "HOUZS", proposeRouteChange) : x.steps.length > 1 ? await proposeJob(deps, { ...args, steps: x.steps }, "HOUZS", proposeRouteChange) : await proposeRouteChange(deps, { ...x.steps[0], ...args, beforePath: null });
    expect(made.isError, made.text).toBe(x.how === "refused");
    expect(h.log.writes).toBe(0);
    for (const word of x.shows) expect(made.text).toContain(word);
    expect(made.text).not.toMatch(/undefined|\[object |NaN/);
    if (x.how !== "bulk") return;
    let sent = 0;
    h.w.answer = () => Promise.resolve(++sent === 3 ? { status: 409, body: { error: "already_delivered" } } : { status: 200, body: { ok: true } });
    const out = await runBulkChange({ ...deps, bulk: memoryRun() }, h.rows.at(-1)!, "zz", true, confirmRouteAction);
    expect(sent, "one bad row does not stop the others").toBe(8);
    expect(out.text).toMatch(/7 of 8/);
    expect(out.text).toContain("already delivered");
  });
});

it("counts what it really ran", () => {
  const ran = Object.entries(tally).filter(([k]) => !/^no (card|job)/.test(k));
  const refused = Object.entries(tally).filter(([k]) => k.startsWith("no card") && k !== "no card: dead end");
  expect(ran.reduce((n, [, v]) => n + v, 0)).toBeGreaterThanOrEqual(10_000);
  expect(refused.reduce((n, [, v]) => n + v, 0), "actions this drill cannot make a card for").toBeLessThanOrEqual(57);
});
