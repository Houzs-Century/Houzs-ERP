// owner 2026-11-30: a Sales Person summary post in the chat moves total_sales.
import { describe, expect, it, vi } from "vitest";
import { maybeAutoApplySummaryTotal } from "../src/services/salesReportAutoApply";

type FirstFn = <T>() => Promise<T | null>;
type AllFn = <T>() => Promise<{ results?: T[] }>;
type BoundQuery = { first: FirstFn; all: AllFn; run: () => Promise<void> };

function makeEnv(opts: {
  user: { email: string | null; position_name: string | null; role_name: string | null } | null;
  attendeeEmails: string[];
  priorTotalSales: number | null;
}): { env: { DB: { prepare: (sql: string) => { bind: (...args: unknown[]) => BoundQuery } } }; updates: Array<{ nextRm: number; projectId: number }>; inserts: unknown[] } {
  const updates: Array<{ nextRm: number; projectId: number }> = [];
  const inserts: unknown[] = [];
  return {
    updates, inserts,
    env: {
      DB: {
        prepare: (sql: string) => ({
          bind: (...args: unknown[]): BoundQuery => {
            const first: FirstFn = async <T,>() => {
              if (/FROM users u/i.test(sql)) return opts.user as unknown as T | null;
              if (/FROM project_finance/i.test(sql)) return (opts.priorTotalSales == null ? { total_sales: null } : { total_sales: opts.priorTotalSales }) as unknown as T | null;
              return null;
            };
            const all: AllFn = async <T,>() => {
              if (/FROM project_sales_attendees/i.test(sql)) {
                return { results: opts.attendeeEmails.map((e) => ({ email: e })) as T[] };
              }
              return { results: [] as T[] };
            };
            const run = async (): Promise<void> => {
              if (/^\s*UPDATE project_finance/i.test(sql)) {
                const [nextRm, projectId] = args as [number, number];
                updates.push({ nextRm, projectId });
              } else if (/^\s*INSERT INTO project_activity/i.test(sql)) {
                inserts.push(args);
              }
            };
            return { first, all, run };
          },
        }),
      },
    },
  };
}

vi.mock("../src/services/projects", () => ({
  logProjectActivity: vi.fn(async () => undefined),
}));

const MELVIN_SUMMARY = `7-9/11 AKEMI @ SPCC HOMELOVE

7/11 - RM38,616
8/11 - RM96,088+250(T)
9/11 - RM72,554

Total - RM207,258+250(T)`;

describe("sales-report summary auto-applies on post", () => {
  it("writes the new Total and logs it when a Sales Person of the event posts a corrected summary", async () => {
    const { env, updates } = makeEnv({
      user: { email: "ahzhang0408@gmail.com", position_name: "Sales Executive", role_name: "Sales Person" },
      attendeeEmails: ["ahzhang0408@gmail.com"],
      priorTotalSales: 203758,
    });
    await maybeAutoApplySummaryTotal(env as never, 62, 45, MELVIN_SUMMARY);
    expect(updates).toEqual([{ nextRm: 207258, projectId: 62 }]);
  });

  it("writes nothing when a Sales Person posts on an event they do not stand at", async () => {
    const { env, updates } = makeEnv({
      user: { email: "ahzhang0408@gmail.com", position_name: "Sales Executive", role_name: "Sales Person" },
      attendeeEmails: ["someoneelse@houzs.com"],
      priorTotalSales: 203758,
    });
    await maybeAutoApplySummaryTotal(env as never, 62, 45, MELVIN_SUMMARY);
    expect(updates).toEqual([]);
  });

  it("writes nothing when the author is outside canSaveSalesReport", async () => {
    const { env, updates } = makeEnv({
      user: { email: "stock@houzs.com", position_name: "Storekeeper", role_name: "Storekeeper Supervisor" },
      attendeeEmails: [],
      priorTotalSales: 203758,
    });
    await maybeAutoApplySummaryTotal(env as never, 62, 999, MELVIN_SUMMARY);
    expect(updates).toEqual([]);
  });

  it("writes nothing when the figure already matches (a re-paste of the same summary)", async () => {
    const { env, updates } = makeEnv({
      user: { email: "ahzhang0408@gmail.com", position_name: "Sales Executive", role_name: "Sales Person" },
      attendeeEmails: ["ahzhang0408@gmail.com"],
      priorTotalSales: 207258,
    });
    await maybeAutoApplySummaryTotal(env as never, 62, 45, MELVIN_SUMMARY);
    expect(updates).toEqual([]);
  });

  it("writes nothing when the note carries bills (not a summary-only post)", async () => {
    const { env, updates } = makeEnv({
      user: { email: "ahzhang0408@gmail.com", position_name: "Sales Executive", role_name: "Sales Person" },
      attendeeEmails: ["ahzhang0408@gmail.com"],
      priorTotalSales: null,
    });
    const bills = `7/11 AKEMI @ SPCC HOMELOVE

1. HC11694 RM10,200 Melvin
2. HC11695 RM6,888 Melvin

Total: RM17,088`;
    await maybeAutoApplySummaryTotal(env as never, 62, 45, bills);
    expect(updates).toEqual([]);
  });
});
