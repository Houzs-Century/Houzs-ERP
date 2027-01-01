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
    mfg_so_audit_log: [],
    mfg_sales_orders: [{ doc_no: "HC-SO-TEST-001", linked_ac_docno: null, company_id: 11, version: 1, delivery_message_status: "Done Send" }],
    dp_orders: [{ id: DP_ID, dp_no: "DP-300115-AAA01", company_id: 11, job_type: "DELIVERY", requested_date: "2030-01-15", delivery_message_status: "Done Send" }],
  });
  h.sb = sb;
  tables = sb.tables;
});
const AT = "2030-01-15T02:00:00.000Z";
const LATER = "2030-01-15T03:00:00.000Z";
const putBack = async (body: unknown, at = AT) => answerFinished(await applyChatCallback(env, body, at));
const NEWER = { finished: false, why: "The customer answered again later. The newer answer was kept.", retry: false };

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

  test("logged before, but it never reached the order: it is written now", async () => {
    await putBack(confirm);
    await putBack(job);
    tables.mfg_sales_orders[0].delivery_message_status = "Done Send";
    tables.mfg_so_audit_log.length = 0;
    tables.dp_orders[0].delivery_message_status = "Done Send";
    expect(await putBack(confirm)).toEqual({ finished: true });
    expect(await putBack(job)).toEqual({ finished: true });
    expect(tables.mfg_sales_orders[0].delivery_message_status).toBe("Done Scheduling");
    expect(tables.dp_orders[0].delivery_message_status).toBe("Done Scheduling");
    expect(tables.wa_message_log).toHaveLength(2);
  });

  test("it reached the order before, and staff changed the order since: their change stays", async () => {
    await putBack(confirm);
    tables.mfg_sales_orders[0].delivery_message_status = "Staff choice";
    tables.mfg_so_audit_log.push({ id: "h", so_doc_no: "HC-SO-TEST-001", company_id: 11, source: "chat-callback", note: "Customer tapped confirm in WhatsApp (cb-1)" });
    expect(await putBack(confirm)).toEqual({ finished: true });
    expect(tables.mfg_sales_orders[0].delivery_message_status).toBe("Staff choice");
  });

  test("the history carries the time the customer answered", async () => {
    await putBack(confirm);
    expect(tables.wa_message_log[0].created_at).toBe(AT);
  });

  test("an older answer never replaces a newer one; the other question is not touched by that", async () => {
    await putBack({ callback_id: "cb-9", event: "amend", ref: "HC-SO-TEST-001", delivery_date: "2030-02-01" }, LATER);
    await putBack({ callback_id: "cb-10", event: "amend", ref: "DP-300115-AAA01", delivery_date: "2030-02-01" }, LATER);
    const { delivery_message_status } = tables.mfg_sales_orders[0];
    expect(await putBack(confirm)).toEqual(NEWER);
    expect(await putBack(job)).toEqual(NEWER);
    expect(tables.mfg_sales_orders[0].delivery_message_status).toBe(delivery_message_status);
    expect(await putBack({ callback_id: "cb-11", event: "property", ref: "HC-SO-TEST-001", house_type: "Condo" })).toEqual({ finished: true });
  });

  test("a job whose answer came in before maintenance and has changed since: a person looks", async () => {
    await applyChatCallback(env, job, null);
    tables.wa_message_log[0].created_at = "2030-01-14T02:00:00.000Z";
    tables.dp_orders[0].delivery_message_status = "Staff choice";
    expect(await putBack(job)).toMatchObject({ finished: false });
    expect(tables.dp_orders[0].delivery_message_status).toBe("Staff choice");
  });

  test("an order nobody knows is not finished, also beside one that is", async () => {
    expect(await putBack({ ...confirm, ref: "HC-SO-TEST-404" })).toMatchObject({ finished: false });
    expect(await putBack({ ...confirm, refs: "HC-SO-TEST-001, HC-SO-TEST-404" })).toEqual({ finished: false, why: "One of the orders was not found.", retry: true });
  });

  test("a 200 that says it did not write is not a finish", () => {
    expect(answerFinished({ status: 200, body: { ok: true, results: [{ docNo: "A", so_request: { written: false, reason: "conflict" } }] } })).toMatchObject({ finished: false });
    expect(answerFinished({ status: 200, body: { ok: true, results: [{ docNo: "A", so_request: { written: false, reason: "nothing_to_write" } }] } })).toEqual({ finished: true });
    expect(answerFinished({ status: 500, body: { error: "log_failed" } })).toMatchObject({ finished: false });
  });
});
