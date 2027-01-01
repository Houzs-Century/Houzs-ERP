import { beforeEach, describe, expect, test, vi } from "vitest";
import { fakeSb } from "../scm/lib/fake-postgrest";
import type { Env } from "../types";

const h = vi.hoisted(() => ({ sb: null as unknown }));
vi.mock("../db/supabase", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isSupabaseConfigured: () => true,
  getSupabaseService: () => h.sb,
}));

import { applyChatCallback } from "../routes/chatCallback";
import { answerFinished } from "./heldAnswers";

const COMPANIES = [{ id: 11, code: "HOUZS" }, { id: 22, code: "2990" }];
const env = { DB: { prepare: () => ({ bind: (code: unknown) => ({ first: async () => COMPANIES.find((c) => c.code === code) ?? null }) }) } } as unknown as Env;
const DP_ID = "11111111-1111-4111-8111-111111111111";
const confirm = { callback_id: "cb-1", event: "confirm", ref: "HC-SO-TEST-001" };
const job = { callback_id: "cb-2", event: "confirm", ref: "DP-300115-AAA01" };

let tables: ReturnType<typeof fakeSb>["tables"];
beforeEach(() => {
  const sb = fakeSb({
    wa_message_log: [],
    mfg_sales_orders: [{ doc_no: "HC-SO-TEST-001", linked_ac_docno: null, company_id: 11, version: 1, delivery_message_status: "Done Send" }],
    dp_orders: [{ id: DP_ID, dp_no: "DP-300115-AAA01", company_id: 11, job_type: "DELIVERY", requested_date: "2030-01-15", delivery_message_status: "Done Send" }],
  });
  h.sb = sb;
  tables = sb.tables;
});
const putBack = async (body: unknown) => answerFinished(await applyChatCallback(env, body, "check"));

describe("a kept customer answer is finished only when the order carries it", () => {
  test("written for the first time", async () => {
    expect(await putBack(confirm)).toEqual({ finished: true });
    expect(await putBack(job)).toEqual({ finished: true });
  });

  test("put back twice: still finished, and written once", async () => {
    await putBack(confirm);
    await putBack(job);
    expect(await putBack(confirm)).toEqual({ finished: true });
    expect(await putBack(job)).toEqual({ finished: true });
    expect(tables.wa_message_log).toHaveLength(2);
  });

  test("logged before, but the order was never updated: a person has to look", async () => {
    await putBack(confirm);
    await putBack(job);
    tables.mfg_sales_orders[0].delivery_message_status = "Done Send";
    tables.dp_orders[0].delivery_message_status = "Done Send";
    expect(await putBack(confirm)).toEqual({ finished: false, why: "The order was not updated: HC-SO-TEST-001." });
    expect(await putBack(job)).toMatchObject({ finished: false });
  });

  test("an order nobody knows is not finished, also beside one that is", async () => {
    expect(await putBack({ ...confirm, ref: "HC-SO-TEST-404" })).toMatchObject({ finished: false });
    expect(await putBack({ ...confirm, refs: "HC-SO-TEST-001, HC-SO-TEST-404" })).toEqual({ finished: false, why: "Order not found: HC-SO-TEST-404." });
  });

  test("a 200 that says it did not write is not a finish", () => {
    expect(answerFinished({ status: 200, body: { ok: true, results: [{ docNo: "A", so_request: { written: false, reason: "conflict" } }] } })).toMatchObject({ finished: false });
    expect(answerFinished({ status: 200, body: { ok: true, results: [{ docNo: "A", so_request: { written: false, reason: "nothing_to_write" } }] } })).toEqual({ finished: true });
    expect(answerFinished({ status: 500, body: { error: "log_failed" } })).toMatchObject({ finished: false });
  });
});
