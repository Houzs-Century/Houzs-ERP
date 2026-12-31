import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";

const calls = { asPerson: [] as number[] };
vi.mock("../routes/mcp", () => ({ connectorUser: async (_env: unknown, id: number) => (id === 7 ? { id } : null) }));
vi.mock("./personalNotice", () => ({ postPersonalNotice: async () => {} }));
vi.mock("./mcp-proactive-run", () => ({
  cronOrigin: () => "https://erp.example",
  asPerson: async (_k: unknown, id: number) => (calls.asPerson.push(id), { ok: true, value: { send: [], deferred: 0, hidden: 0 } }),
}));

const { runOwnerAlerts } = await import("./mcp-alerts-run");

type Fake = { done?: number[]; off?: boolean; recorded?: string[] };

function env({ done = [], off = false, recorded = [] }: Fake): Env {
  const rows = (sql: string, args: unknown[]): Record<string, unknown>[] => {
    if (sql.includes("FROM job_runs")) return recorded.filter((at) => at >= String(args[1])).map(() => ({ ran: 1 }));
    if (sql.includes("FROM mcp_alert_types")) return off ? [] : [{ alert_type: "so_overdue", enabled: true }];
    if (sql.includes("FROM mcp_alert_runs")) return done.map((user_id) => ({ user_id }));
    if (sql.includes("scm.mfg_sales_orders")) {
      return [7, 8].map((user_id) => ({ doc_no: `ZZ-${user_id}`, company_id: 1, status: "CONFIRMED", debtor_name: "ZZ", due: "2026-12-01", user_id }));
    }
    return [];
  };
  const prepare = (sql: string) => ({
    bind: (...args: unknown[]) => ({ all: async () => ({ results: rows(sql, args) }), first: async () => ({ user_id: 1 }), run: async () => ({}) }),
    all: async () => ({ results: rows(sql, []) }),
  });
  return { DB: { prepare } } as unknown as Env;
}

const nowMs = Date.parse("2026-12-17T02:00:00Z");
const beforeRunHour = Date.parse("2026-12-16T22:00:00Z");
const yesterday = "2026-12-16T00:00:00.000Z";
const today = "2026-12-17T00:00:00.000Z";
const run = async (fake: Fake, at = nowMs) => {
  const record = vi.fn(async (send: () => Promise<void>) => send());
  const out = await runOwnerAlerts(env(fake), undefined, at, { dryRun: false, anyHour: false, record });
  return { out, record };
};

beforeEach(() => {
  calls.asPerson.length = 0;
});

describe("the daily alert send", () => {
  it("is timed as its own run, and signs in only for people who may use the connector", async () => {
    const { out, record } = await run({});
    expect(record).toHaveBeenCalledTimes(1);
    expect(calls.asPerson).toEqual([7]);
    expect(out).toMatchObject({ done: 2, noAccess: 1, left: 0 });
  });

  it("records one run a day when no alert type is switched on, so it does not read as missed", async () => {
    const first = await run({ off: true, recorded: [yesterday] });
    expect(first.record).toHaveBeenCalledTimes(1);
    expect(first.out).toMatchObject({ reason: "no alert type is switched on", done: 0 });
    expect(calls.asPerson).toEqual([]);
    expect((await run({ off: true, recorded: [today] })).record).not.toHaveBeenCalled();
  });

  it("records nothing more once everyone is done and the day has its run", async () => {
    expect((await run({ done: [7, 8], recorded: [today] })).record).not.toHaveBeenCalled();
    expect((await run({ done: [7, 8], recorded: [yesterday] })).record).toHaveBeenCalledTimes(1);
  });

  it("a run recorded before the run hour does not stand in for the day's run", async () => {
    const threeAm = "2026-12-16T19:00:00.000Z";
    const halfPastEight = Date.parse("2026-12-17T00:30:00Z");
    expect((await run({ off: true, recorded: [threeAm] }, Date.parse(today))).record).toHaveBeenCalledTimes(1);
    expect((await run({ off: true, recorded: [threeAm, today] }, halfPastEight)).record).not.toHaveBeenCalled();
  });

  it("before the run hour, records only for a job that has never run", async () => {
    expect((await run({}, beforeRunHour)).record).toHaveBeenCalledTimes(1);
    expect((await run({ recorded: [yesterday] }, beforeRunHour)).record).not.toHaveBeenCalled();
    expect(calls.asPerson).toEqual([]);
  });
});
