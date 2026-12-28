import { describe, expect, test, vi } from "vitest";

import { fakeSb } from "../scm/lib/fake-postgrest";

const h = vi.hoisted(() => ({ sb: null as unknown }));
vi.mock("../db/supabase", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isSupabaseConfigured: () => true,
  getSupabaseService: () => h.sb,
}));

import chatCallback from "./chatCallback";

const KEY = "test-chat-key";
const COMPANIES = [{ id: 11, code: "HOUZS" }, { id: 22, code: "2990" }];
const DP_ID = "11111111-1111-4111-8111-111111111111";
const OUTSIDE_ID = "22222222-2222-4222-8222-222222222222";
const ROW_KEY = `DP:${DP_ID}`;

function seed() {
  const sb = fakeSb({
    wa_message_log: [],
    mfg_sales_orders: [{ doc_no: "HC-SO-TEST-001", linked_ac_docno: null, company_id: 11, version: 1 }],
    dp_orders: [
      { id: DP_ID, dp_no: "DP-300115-AAA01", company_id: 11, job_type: "DELIVERY", requested_date: "2030-01-15", delivery_message_status: "Done Send" },
      { id: OUTSIDE_ID, dp_no: "DP-300115-BBB01", company_id: 33, job_type: "DELIVERY", requested_date: "2030-01-15", delivery_message_status: "Done Send" },
    ],
  });
  h.sb = sb;
  return sb.tables;
}

const DB = {
  prepare: () => ({ bind: (code: unknown) => ({ first: async () => COMPANIES.find((c) => c.code === code) ?? null }) }),
};

async function tap(body: Record<string, unknown>) {
  const res = await chatCallback.request("/", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Chat-Key": KEY },
    body: JSON.stringify(body),
  }, { CHAT_CALLBACK_KEY: KEY, DB });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("a customer's tap on a DP delivery that has no Sales Order", () => {
  test("Confirm lands on the job behind the DP number, once", async () => {
    const tables = seed();
    const body = { callback_id: "cb-1", event: "confirm", ref: "DP-300115-AAA01" };

    const first = await tap(body);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ ok: true, recorded: true, applied: false, ref: ROW_KEY, refs: [ROW_KEY] });
    expect(tables.dp_orders[0]).toMatchObject({ delivery_message_status: "Done Scheduling", requested_date: "2030-01-15" });
    expect(tables.wa_message_log.map((r) => [r.company_id, r.doc_no, r.source])).toEqual([[11, ROW_KEY, "chat-callback"]]);

    expect((await tap(body)).body).toMatchObject({ ok: true, duplicate: true });
    expect(tables.wa_message_log).toHaveLength(1);
  });

  test("Amend is a request: the job's own date does not move", async () => {
    const tables = seed();
    const res = await tap({ callback_id: "cb-2", event: "amend", ref: "DP-300115-AAA01", delivery_date: "20/01/2030", reason: "Travelling" });
    expect(res.status).toBe(200);
    expect(tables.dp_orders[0]).toMatchObject({ delivery_message_status: "Pending Reschedule (D)", requested_date: "2030-01-15" });
  });

  test("one message for an order and a DP delivery records both", async () => {
    const tables = seed();
    const res = await tap({ callback_id: "cb-3", event: "confirm", ref: "HC-SO-TEST-001", refs: "HC-SO-TEST-001, DP-300115-AAA01" });
    expect(res.status).toBe(200);
    expect(res.body.refs).toEqual(["HC-SO-TEST-001", ROW_KEY]);
    expect(res.body.unknown).toBeUndefined();
    expect(tables.dp_orders[0].delivery_message_status).toBe("Done Scheduling");
  });

  test("a DP number of a company outside the key answers like one that does not exist", async () => {
    const tables = seed();
    for (const ref of ["DP-300115-BBB01", "DP-300115-ZZZ01"]) {
      const res = await tap({ callback_id: "cb-4", event: "confirm", ref });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "unknown_ref", reason: `no order ${ref}` });
    }
    expect(tables.dp_orders[1].delivery_message_status).toBe("Done Send");
    expect(tables.wa_message_log).toEqual([]);
  });
});
