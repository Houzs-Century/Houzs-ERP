// Who a till warning and the end-of-event summary tell: the POS desk of that
// company and the event's person in charge, in the app, never by mail.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";

const notices = vi.fn(async (..._args: unknown[]) => undefined);
const desk = vi.fn(async (..._args: unknown[]) => ({ userIds: [11], byRole: true }));
const mail = vi.fn();

type Row = Record<string, unknown>;
const state: { terminals: Row[]; open: Row[]; events: Row[]; pic: Row[]; writes: Row[] } = { terminals: [], open: [], events: [], pic: [], writes: [] };

const rowsFor = (query: unknown): Row[] => {
  const text = JSON.stringify(query);
  if (text.includes("DISTINCT company_id")) return [{ company_id: 1 }];
  if (text.includes("pic_id")) return state.pic;
  if (text.includes("FROM pos_event_links")) return state.events;
  return state.terminals;
};

vi.mock("./personalNotice", () => ({ postPersonalNotice: (...a: unknown[]) => notices(...a) }));
vi.mock("./permissionHolders", () => ({ usersOnDeskFor: (...a: unknown[]) => desk(...a) }));
vi.mock("./email", () => ({ sendEmail: (...a: unknown[]) => mail(...a) }));
vi.mock("../routes/lib/pos-report-load", () => ({ loadReportSales: async () => [] }));
vi.mock("../db/client", () => ({
  getDb: () => ({
    execute: async (q: unknown) => rowsFor(q),
    select: (cols?: unknown) => ({ from: () => ({ where: () => (cols ? { limit: async () => [] } : Promise.resolve(state.open)) }) }),
    insert: () => ({ values: () => ({ returning: async () => [{ id: 55 }] }) }),
    update: () => ({ set: (v: Row) => ({ where: async () => { state.writes.push(v); } }) }),
  }),
}));

const { runPosAlerts } = await import("./posAlerts");

const NOW = Date.parse("2026-10-23T06:00:00Z");
const terminal = (over: Row = {}): Row => ({
  id: 1, code: "T02", device_name: null, active: true, project_id: 9, event_name: "AEON", event_start: "2026-10-20", event_end: "2026-10-30",
  prepared_at: "2026-10-01T00:00:00Z", last_seen_at: null, last_sync_at: "2026-10-23T00:00:00Z", pending_count: 0, pending_amount_sen: 0,
  last_known_pending_count: 4, last_known_pending_sen: 12000, db_empty_at: "2026-10-23T05:00:00Z", ...over,
});

beforeEach(() => {
  notices.mockClear();
  desk.mockClear();
  mail.mockClear();
  Object.assign(state, { terminals: [terminal()], open: [], events: [], pic: [{ id: 22 }], writes: [] });
});

describe("runPosAlerts", () => {
  it("tells the company's POS desk and the event's person in charge, and sends no mail", async () => {
    const r = await runPosAlerts({} as Env, NOW);
    expect(r).toMatchObject({ opened: 1, told: 1, errors: 0 });
    expect(desk).toHaveBeenCalledWith(expect.anything(), "pos.manage", { companyId: 1 });
    expect(notices).toHaveBeenCalledTimes(1);
    expect(notices.mock.calls[0]![1]).toMatchObject({ userIds: [11, 22], source: "pos_alert:55", title: expect.stringContaining("T02"), body: expect.stringContaining("Sync Status") });
    expect(mail).not.toHaveBeenCalled();
  });

  it("tells again a day later, not within the day", async () => {
    const open = { id: 55, type: "DATA_LOST", terminal_id: 1, project_id: 9, resolved_at: null, last_resent_at: null };
    state.open = [{ ...open, email_sent_at: "2026-10-23T05:00:00Z" }];
    expect((await runPosAlerts({} as Env, NOW)).told).toBe(0);
    state.open = [{ ...open, email_sent_at: "2026-10-22T05:00:00Z" }];
    expect((await runPosAlerts({} as Env, NOW)).told).toBe(1);
    expect(state.writes.at(-1)).toHaveProperty("last_resent_at");
  });

  it("the finished event's summary is one notice to the same people", async () => {
    state.terminals = [terminal({ db_empty_at: null })];
    state.events = [{ id: 3, project_id: 9, name: "AEON", end_date: "2026-10-20", summary_sent_at: null }];
    const r = await runPosAlerts({} as Env, NOW);
    expect(r.summaries).toBe(1);
    expect(notices.mock.calls[0]![1]).toMatchObject({ userIds: [11, 22], source: "pos_summary:9", body: expect.stringContaining("0 bill(s)") });
    expect(mail).not.toHaveBeenCalled();
  });
});
