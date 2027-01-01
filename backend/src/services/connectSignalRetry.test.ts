import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { fakeSb, type Row } from "../scm/lib/fake-postgrest";

const { world } = vi.hoisted(() => ({ world: { sb: null as unknown, caseRow: null as Record<string, unknown> | null } }));

vi.mock("../db/supabase", () => ({ getSupabaseService: () => world.sb, isSupabaseConfigured: () => true }));
vi.mock("./assr", () => ({
  attachDeliveryOrders: async (_e: unknown, rows: Array<Record<string, unknown>>) => { for (const r of rows) r.do_numbers = "DO-1"; },
}));

import { retryConnectSignals } from "./connectSignalRetry";
import { signalServiceCase } from "./assrConnectSignals";
import { sendServiceCaseReceivedAck } from "./assrConnectAck";
import { signalBalancePaidBestEffort } from "../scm/lib/connect-balance-paid";
import { SIGNAL_MAX_TRIES, SIGNAL_RETRY_MS } from "./transferItems";

const env = {
  CONNECT_WEBHOOK_URL: "https://chat.example.test", CONNECT_WEBHOOK_KEY: "k",
  DB: { prepare: () => ({ bind: () => ({ first: async () => world.caseRow }) }) },
} as unknown as Env;

let tables: Record<string, Row[]>;
const items = () => tables.transfer_log!;
const fetchMock = vi.fn();
const answer = (status: number) => fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: status < 300, triggered: ["Service Case Received"] }), { status }));
const later = (n = 1) => Date.now() + n * SIGNAL_RETRY_MS + 60_000;

const PAID = { docNo: "HC-SO-Z1", companyId: 1, amountSen: 100_00 };
const pay = () => signalBalancePaidBestEffort(world.sb, env, PAID);
const ACK = { assrNo: "ASSR/2701-001", soNo: "HC-SO-Z1", customerName: "ZZTEST", phone: "+60120000000", refNo: null, companyCode: "HOUZS", deliveryOrder: null };

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
  world.caseRow = { assr_no: "ASSR/2701-001", customer_name: "ZZTEST", phone: "+60120000000", company_id: 1 };
  tables = {
    transfer_log: [],
    companies: [{ id: 1, code: "HOUZS" }],
    mfg_sales_orders: [{ doc_no: "HC-SO-Z1", company_id: 1, debtor_name: "ZZTEST", phone: "+60120000000", status: "CONFIRMED", total_revenue_sen: 100_00, local_total_sen: 100_00 }],
    mfg_sales_order_payments: [{ so_doc_no: "HC-SO-Z1", amount_sen: 100_00 }],
    wa_message_log: [{ id: "w1", company_id: 1, doc_no: "HC-SO-Z1", success: true }],
    mfg_sales_orders_with_payment_totals: [],
  };
  world.sb = fakeSb(tables);
});

describe("a signal Houzs Connect never answered", () => {
  it("is recorded without the customer's name or phone, tried again, and settled when it gets through", async () => {
    answer(503);
    await pay();
    expect(items()).toMatchObject([{ transfer: "connect_signal", item_key: "balance_paid:HC-SO-Z1", status: "pending", attempts: 1 }]);
    expect(JSON.stringify(items())).not.toMatch(/ZZTEST|\+6012/);

    answer(200);
    expect(await retryConnectSignals(env, Date.now())).toMatchObject({ tried: 0 });
    expect(await retryConnectSignals(env, later())).toMatchObject({ tried: 1, sent: 1 });
    expect(items()).toMatchObject([{ status: "sent", attempts: 2, reason: null }]);
    expect(await retryConnectSignals(env, later(3))).toMatchObject({ tried: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("is given up after the last try and stays as failed", async () => {
    answer(503);
    await pay();
    for (let n = 1; n <= SIGNAL_MAX_TRIES + 2; n++) await retryConnectSignals(env, later(n * 2));
    expect(fetchMock).toHaveBeenCalledTimes(SIGNAL_MAX_TRIES);
    expect(items()).toMatchObject([{ status: "failed", attempts: SIGNAL_MAX_TRIES }]);
  });

  it("is not sent once the order owes money again", async () => {
    answer(503);
    await pay();
    tables.mfg_sales_order_payments!.push({ so_doc_no: "HC-SO-Z1", amount_sen: -50_00 });
    await retryConnectSignals(env, later());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(items()).toMatchObject([{ status: "closed" }]);
  });

  it("for a case closed since is dropped for the finished trip and sent for the closing, whichever came last", async () => {
    answer(503);
    await signalServiceCase(env, 7, "case_closed");
    await signalServiceCase(env, 7, "leg_completed");
    world.caseRow = { ...world.caseRow, stage: "completed" };
    answer(200);
    fetchMock.mockClear();
    expect(await retryConnectSignals(env, later())).toMatchObject({ tried: 2, sent: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(String((fetchMock.mock.calls[0] as [string, { body: string }])[1].body)) as { automation: string };
    expect(sent.automation).toBe("Service Case Closed");
  });

  it("is not sent as closed when the case was opened again", async () => {
    answer(503);
    await signalServiceCase(env, 7, "case_closed");
    world.caseRow = { ...world.caseRow, stage: "under_verification" };
    await retryConnectSignals(env, later());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(items()).toMatchObject([{ status: "closed" }]);
  });
});

describe("a signal Houzs Connect refused", () => {
  it("is kept as refused and not sent again", async () => {
    answer(422);
    await pay();
    expect(items()).toMatchObject([{ status: "refused" }]);
    await retryConnectSignals(env, later());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('the "case received" message to the customer', () => {
  it("is never sent a second time by itself when the answer is unclear", async () => {
    fetchMock.mockRejectedValue(new Error("timed out"));
    await sendServiceCaseReceivedAck(env, ACK);
    expect(items()).toMatchObject([{ transfer: "connect_case_received", status: "failed", reason: expect.stringContaining("may or may not have got it") }]);
    await retryConnectSignals(env, later());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("is recorded as sent when Houzs Connect took it", async () => {
    answer(200);
    await sendServiceCaseReceivedAck(env, ACK);
    expect(items()).toMatchObject([{ status: "sent" }]);
  });
});

describe("the demo company", () => {
  it("leaves no record and sends nothing", async () => {
    answer(200);
    await sendServiceCaseReceivedAck({ ...env, STORE_REVIEW_COMPANY_CODE: "DEMO" } as Env, { ...ACK, companyCode: "DEMO" });
    expect(items()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
