import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabasePanel, formatBytes, type DatabaseHealth, type DatabaseMemory } from "./DatabasePanel";

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));

vi.mock("../../api/client", () => ({ api: { get: apiGet } }));
vi.mock("../../hooks/useQuery", async () => {
  const React = await import("react");
  return {
    useQuery: (_key: string, fn: () => Promise<unknown>, deps: unknown[] = []) => {
      const [data, setData] = React.useState<unknown>(null);
      React.useEffect(() => {
        void fn().then(setData);
      }, deps);
      return { data, loading: data === null, error: null, fetching: false, placeholder: false, reload: () => {} };
    },
  };
});

const PAYLOAD: DatabaseHealth = {
  ok: true,
  checkedAt: "2026-10-05T02:00:00Z",
  limitedVisibility: true,
  visibilityNote: "May not look inside 3 other session(s).",
  server: { ok: true, value: 12, limit: null, threshold: "restart", verdict: "ok", startedAt: "2026-10-01T00:00:00Z" },
  longTransactions: {
    ok: true,
    value: 1,
    limit: null,
    threshold: "over 30 s",
    verdict: "critical",
    sessions: [{ seconds: 420, state: "idle in transaction", waitEventType: null, query: "UPDATE orders SET x = 1" }],
  },
  lockWaits: { ok: false, error: "canceling statement due to statement timeout" },
  connections: {
    ok: true, value: 70, limit: 90, threshold: "70%", verdict: "warning", poolerCap: 60,
    accounts: [{ account: "houzs_connect", used: 41 }, { account: "postgres", used: 29 }],
  },
  databaseSize: {
    ok: true,
    value: 2 * 1024 ** 3,
    limit: null,
    threshold: "info",
    verdict: "ok",
    largestTables: [{ name: "public.audit_events", bytes: 512 * 1024 ** 2 }],
  },
  tempFiles: { ok: true, value: 0, limit: null, threshold: "info", verdict: "ok", tempFiles: 0, statsReset: null },
};

const MEMORY: DatabaseMemory = {
  now: { ok: true, at: "2026-12-28T04:37:00Z", verdict: "ok", leftPercent: 42, swapUsedPercent: 12, load1: 0.4, connections: 31 },
  samples: [],
};
const serve = (memory: DatabaseMemory, hour: DatabaseMemory = memory) =>
  apiGet.mockImplementation(async (path: string) => (path.includes("?hour=") ? hour : path.endsWith("/memory") ? memory : PAYLOAD));

describe("DatabasePanel memory", () => {
  afterEach(() => vi.useRealTimers());

  it("warns in plain words when memory is short", async () => {
    serve({ now: { ...MEMORY.now, ok: true, verdict: "warning", leftPercent: 8, swapUsedPercent: 83 } as DatabaseMemory["now"], samples: [] });
    render(<DatabasePanel />);
    expect(await screen.findByText("8% free")).toBeTruthy();
    expect(screen.getByText("The database server is short of memory.")).toBeTruthy();
    expect(screen.getByText(/83% used/)).toBeTruthy();
  });

  it("says not measured instead of OK", async () => {
    serve({ now: { ok: false, error: "Nothing has been recorded yet" }, samples: [] });
    render(<DatabasePanel />);
    expect(await screen.findByText("Not measured")).toBeTruthy();
    expect(screen.getByText("Nothing has been recorded yet")).toBeTruthy();
  });

  it("shows who was connected and the longest statement, hour by hour", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-28T04:50:00Z") });
    serve(MEMORY, {
      now: MEMORY.now,
      samples: [{
        at: "2026-12-28T04:37:00Z", tight: true,
        memory: { ok: true, totalBytes: 2 * 1024 ** 3, availableBytes: 1024 ** 3, swapTotalBytes: 1024 ** 3, swapUsedBytes: 1024 ** 3, load1: 6, connections: 41 },
        sessions: { groups: [{ account: "postgres", app: "Hyperdrive", state: "active", count: 5 }], longest: { seconds: 12, account: "postgres", app: "Hyperdrive", shape: "SELECT * FROM t WHERE id = ?" } },
      }, { at: "2026-12-28T04:38:00Z", tight: true, memory: { ok: false, error: "no answer" }, sessions: null }],
    });
    render(<DatabasePanel />);
    fireEvent.click(await screen.findByText("Show the records of the last 4 days"));
    expect(await screen.findByText("postgres via Hyperdrive, active: 5")).toBeTruthy();
    expect(screen.getByText("SELECT * FROM t WHERE id = ?")).toBeTruthy();
    expect(screen.getByText("The open connections were not recorded at this time")).toBeTruthy();
    expect(screen.getByText(/1\.0 GB of 2\.0 GB memory free, 1\.0 GB of 1\.0 GB swap used, load 6, 41 connections/)).toBeTruthy();
    expect(apiGet).toHaveBeenCalledWith("/api/admin/health/database/memory?hour=2026-12-28T04");
    fireEvent.click(screen.getByText("Earlier hour"));
    expect(apiGet).toHaveBeenCalledWith("/api/admin/health/database/memory?hour=2026-12-28T03");
  });
});

describe("DatabasePanel", () => {
  it("shows each verdict, the limit, the failed metric and the visibility note", async () => {
    serve(MEMORY);
    render(<DatabasePanel />);

    expect(await screen.findByText("Critical")).toBeTruthy();
    expect(screen.getByText("Warning")).toBeTruthy();
    expect(screen.getByText("/ 90")).toBeTruthy();
    expect(screen.getByText(/houzs_connect 41, postgres 29/)).toBeTruthy();
    expect(screen.getByText(/statement timeout/)).toBeTruthy();
    expect(screen.getByText(/3 other session/)).toBeTruthy();
    expect(screen.getByText("UPDATE orders SET x = 1")).toBeTruthy();
    expect(apiGet).toHaveBeenCalledWith("/api/admin/health/database");
  });

  it("shows the answer time and the last restart", async () => {
    serve(MEMORY);
    render(<DatabasePanel />);
    expect(await screen.findByText("12 ms")).toBeTruthy();
    expect(screen.getByText(/Last database restart/)).toBeTruthy();
  });

  it("formats bytes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2 * 1024 ** 3)).toBe("2.0 GB");
  });
});
