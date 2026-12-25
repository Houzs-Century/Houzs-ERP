import { afterEach, describe, expect, it } from "vitest";
import type { Db, Row } from "./db";
import { setDeliveryDate, useScheduleForTests, type ScheduleCall } from "./set-date";
import type { Env } from "../../types";

function fakeDb(jobs: Row[]): Db & { sent: string[] } {
  const sent: string[] = [];
  const db = {
    sent,
    async query<T extends Row = Row>(text: string): Promise<T[]> {
      sent.push(text);
      if (text.includes("FROM scm.delivery_orders d")) return jobs as T[];
      return [] as T[];
    },
    async tx<T>(fn: (tx: Db) => Promise<T>): Promise<T> { return fn(db); },
  };
  return db;
}

const job = (over: Record<string, unknown> = {}) => ({
  key: "do-1", so_doc_no: "SO-1", do_number: "DO-1", debtor_name: "Tan", status: "CONFIRMED", planned_date: null, ...over,
});
const who = { id: 7, name: "Lim", email: "lim@x.com", companyId: 1, threeplId: "t-1", threeplName: "NE Transport", ip: null };
const env = {} as Env;

let undo: (() => void) | null = null;
afterEach(() => { undo?.(); undo = null; });

function schedule(answer: { status: number; body: unknown }) {
  const calls: Array<Parameters<ScheduleCall>[0]> = [];
  undo = useScheduleForTests(async (input) => { calls.push(input); return answer; });
  return calls;
}

describe("3PL sets a delivery date", () => {
  it("moves the Sales Order through the board's schedule door, as the 3PL person", async () => {
    const calls = schedule({ status: 200, body: { ok: true } });
    const db = fakeDb([job()]);
    const out = await setDeliveryDate(env, db, who, { key: "do-1", date: "2026-12-24" });
    expect(out).toEqual({ ok: true, soDocNo: "SO-1", plannedDate: "2026-12-24" });
    expect(calls).toEqual([{ env, companyId: 1, target: { type: "so", id: "SO-1" }, date: "2026-12-24", actorLabel: "Lim (NE Transport, 3PL)" }]);
    expect(db.sent.some((t) => t.includes("INSERT INTO scm.threepl_events"))).toBe(true);
  });

  it("refuses a delivery that is not on the 3PL's fleet", async () => {
    const calls = schedule({ status: 200, body: {} });
    const out = await setDeliveryDate(env, fakeDb([job()]), who, { key: "do-other", date: "2026-12-24" });
    expect(out).toMatchObject({ ok: false, status: 404 });
    expect(calls).toHaveLength(0);
  });

  it("refuses a delivered job and a bad date", async () => {
    schedule({ status: 200, body: {} });
    expect(await setDeliveryDate(env, fakeDb([job({ status: "SIGNED" })]), who, { key: "do-1", date: "2026-12-24" }))
      .toMatchObject({ ok: false, status: 409 });
    expect(await setDeliveryDate(env, fakeDb([job()]), who, { key: "do-1", date: "24/12/2026" }))
      .toMatchObject({ ok: false, status: 400 });
  });

  it("says the order is busy when the board's door refuses with a conflict", async () => {
    schedule({ status: 409, body: { error: "so_version_conflict" } });
    const out = await setDeliveryDate(env, fakeDb([job()]), who, { key: "do-1", date: "2026-12-24" });
    expect(out).toMatchObject({ ok: false, status: 409 });
  });
});
