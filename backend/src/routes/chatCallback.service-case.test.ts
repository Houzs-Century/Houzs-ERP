import { describe, expect, test, vi } from "vitest";

import { fakeSb, type Row } from "../scm/lib/fake-postgrest";

const h = vi.hoisted(() => ({ sb: null as unknown }));
vi.mock("../db/supabase", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isSupabaseConfigured: () => true,
  getSupabaseService: () => h.sb,
}));

import chatCallback from "./chatCallback";
import { recordAssrChatTap } from "../scm/lib/assr-arrangement-message";

const KEY = "test-chat-key";
const FIRST_COMPANY = 11;
const SECOND_COMPANY = 22;
const OUTSIDE_COMPANY = 33;

const COMPANIES = [
  { id: FIRST_COMPANY, code: "HOUZS" },
  { id: SECOND_COMPANY, code: "2990" },
  { id: OUTSIDE_COMPANY, code: "OUTSIDE" },
];

const FIRST_CASE = "ASSR/TEST-FIRST";
const SECOND_CASE = "ASSR/TEST-SECOND";
const OUTSIDE_CASE = "ASSR/TEST-OUTSIDE";
const ABSENT_CASE = "ASSR/TEST-ABSENT";

const CASES = [
  { id: 501, assr_no: FIRST_CASE, company_id: FIRST_COMPANY, sched_delivery_date: "2030-01-15" },
  { id: 502, assr_no: SECOND_CASE, company_id: SECOND_COMPANY, sched_delivery_date: "2030-01-16" },
  { id: 503, assr_no: OUTSIDE_CASE, company_id: OUTSIDE_COMPANY, sched_delivery_date: "2030-01-17" },
];

const CASE_LOOKUP = /FROM assr_cases WHERE assr_no = \?(?: AND company_id (?:= \?|IN \(\?(?:, \?)*\)))? LIMIT 1$/;

function fakeD1(companies: typeof COMPANIES | null, unreadableCode: string | null = null) {
  const caseLookups: unknown[][] = [];
  const timeline: unknown[][] = [];
  const prepare = (sql: string) => ({
    bind: (...binds: unknown[]) => ({
      first: async () => {
        if (sql.includes("FROM companies")) {
          if (!companies || binds[0] === unreadableCode) throw new Error("companies master unreadable");
          return companies.find((company) => company.code === binds[0]) ?? null;
        }
        if (!CASE_LOOKUP.test(sql)) throw new Error(`unexpected read: ${sql}`);
        if ((sql.match(/\?/g) ?? []).length !== binds.length) throw new Error(`binds do not match placeholders: ${sql}`);
        caseLookups.push(binds);
        const [assrNo, ...companyIds] = binds;
        return CASES.find((row) => row.assr_no === assrNo && (companyIds.length === 0 || companyIds.includes(row.company_id))) ?? null;
      },
      run: async () => {
        if (!sql.includes("INSERT INTO assr_activity")) throw new Error(`unexpected write: ${sql}`);
        timeline.push(binds);
        return { success: true };
      },
    }),
  });
  return { prepare, caseLookups, timeline };
}

function seedLog(rows: Row[]) {
  const sb = fakeSb({ wa_message_log: rows });
  h.sb = sb;
  return sb.tables.wa_message_log;
}

async function tap(d1: ReturnType<typeof fakeD1>, body: Record<string, unknown>) {
  const env = { CHAT_CALLBACK_KEY: KEY, DB: d1 };
  const res = await chatCallback.request("/", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Chat-Key": KEY },
    body: JSON.stringify(body),
  }, env);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("a Service Case tap on the key two companies share", () => {
  test("a case of the second company is found and recorded under that company", async () => {
    const log = seedLog([]);
    const d1 = fakeD1(COMPANIES);

    const confirm = await tap(d1, { callback_id: "cb-confirm", event: "confirm", ref: SECOND_CASE, leg: "delivery" });
    expect(confirm.status).toBe(200);
    expect(confirm.body).toMatchObject({ ok: true, event: "confirm", recorded: true, ref: `${SECOND_CASE}#delivery`, applied: false });

    const amend = await tap(d1, {
      callback_id: "cb-amend", event: "amend", ref: SECOND_CASE, leg: "delivery", delivery_date: "20/01/2030", reason: "Date Unavailable",
    });
    expect(amend.status).toBe(200);
    expect(amend.body).toMatchObject({ ok: true, event: "amend", recorded: true, applied: false });

    expect(d1.caseLookups).toEqual([
      [SECOND_CASE, FIRST_COMPANY, SECOND_COMPANY],
      [SECOND_CASE, FIRST_COMPANY, SECOND_COMPANY],
    ]);
    expect(log.map((row) => [row.company_id, row.doc_no, row.source])).toEqual([
      [SECOND_COMPANY, `${SECOND_CASE}#delivery`, "chat-callback"],
      [SECOND_COMPANY, `${SECOND_CASE}#delivery`, "chat-callback"],
    ]);
    expect(d1.timeline.map(([caseId, action, , toValue]) => [caseId, action, toValue])).toEqual([
      [502, "whatsapp_confirm", null],
      [502, "whatsapp_amend", "2030-01-20"],
    ]);
  });

  test("a case of the first company is still found and recorded under it", async () => {
    const log = seedLog([]);
    const d1 = fakeD1(COMPANIES);

    const res = await tap(d1, { callback_id: "cb-first", event: "confirm", ref: FIRST_CASE, leg: "delivery" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, event: "confirm", recorded: true, ref: `${FIRST_CASE}#delivery`, applied: false });
    expect(log.map((row) => [row.company_id, row.doc_no, row.source])).toEqual([
      [FIRST_COMPANY, `${FIRST_CASE}#delivery`, "chat-callback"],
    ]);
    expect(d1.timeline.map(([caseId, action]) => [caseId, action])).toEqual([[501, "whatsapp_confirm"]]);
  });

  test("a case of a company outside the key answers exactly like a case that does not exist", async () => {
    const log = seedLog([]);
    const d1 = fakeD1(COMPANIES);

    for (const ref of [OUTSIDE_CASE, ABSENT_CASE]) {
      const res = await tap(d1, { callback_id: "cb-outside", event: "confirm", ref, leg: "delivery" });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "unknown_ref", reason: `no service case ${ref}` });
    }

    expect(log).toEqual([]);
    expect(d1.timeline).toEqual([]);
  });

  test("the duplicate probe reads the log under the case's own company", async () => {
    const underFirstCompany: Row = {
      id: "row-under-first-company", company_id: FIRST_COMPANY, doc_no: `${SECOND_CASE}#delivery`, source: "chat-callback",
      payload: JSON.stringify({ callback_id: "cb-repeat", event: "confirm" }),
    };
    const log = seedLog([underFirstCompany]);
    const d1 = fakeD1(COMPANIES);
    const body = { callback_id: "cb-repeat", event: "confirm", ref: SECOND_CASE, leg: "delivery" };

    const first = await tap(d1, body);
    expect(first.body).toMatchObject({ ok: true, recorded: true });
    expect(log).toHaveLength(2);
    expect(log[1]).toMatchObject({ company_id: SECOND_COMPANY, doc_no: `${SECOND_CASE}#delivery`, source: "chat-callback" });

    const repeat = await tap(d1, body);
    expect(repeat.body).toMatchObject({ ok: true, duplicate: true, id: log[1].id, applied: false });
    expect(log).toHaveLength(2);
    expect(d1.timeline).toHaveLength(1);
  });

  test("an install whose company master cannot be read still looks the case up with no company predicate", async () => {
    const log = seedLog([]);
    const d1 = fakeD1(null);

    const res = await tap(d1, { callback_id: "cb-single", event: "confirm", ref: FIRST_CASE, leg: "delivery" });

    expect(res.status).toBe(200);
    expect(d1.caseLookups).toEqual([[FIRST_CASE]]);
    expect(log.map((row) => [row.company_id, row.doc_no])).toEqual([[FIRST_COMPANY, `${FIRST_CASE}#delivery`]]);
  });

  test.each(["HOUZS", "2990"])("when only the %s company row cannot be read, a case of either company is still recorded under its own", async (unreadableCode) => {
    const log = seedLog([]);
    const d1 = fakeD1(COMPANIES, unreadableCode);

    for (const ref of [FIRST_CASE, SECOND_CASE]) {
      const res = await tap(d1, { callback_id: `cb-${ref}`, event: "confirm", ref, leg: "delivery" });
      expect(res.status).toBe(200);
    }

    expect(d1.caseLookups).toEqual([[FIRST_CASE], [SECOND_CASE]]);
    expect(log.map((row) => [row.company_id, row.doc_no])).toEqual([
      [FIRST_COMPANY, `${FIRST_CASE}#delivery`],
      [SECOND_COMPANY, `${SECOND_CASE}#delivery`],
    ]);
  });

  test("an empty company list matches no case, where null means no predicate", async () => {
    const log = seedLog([]);
    const d1 = fakeD1(COMPANIES);
    type TapArgs = Parameters<typeof recordAssrChatTap>;

    const tap = await recordAssrChatTap({ DB: d1 } as unknown as TapArgs[0], h.sb as TapArgs[1], {
      companyIds: [], assrNo: FIRST_CASE, leg: "delivery", seq: 1, callbackId: "cb-empty", event: "confirm",
      phone: null, requestedDate: null, reason: null, note: null, arrivedAt: null,
    });

    expect(tap).toBeNull();
    expect(d1.caseLookups).toEqual([]);
    expect(log).toEqual([]);
    expect(d1.timeline).toEqual([]);
  });
});
