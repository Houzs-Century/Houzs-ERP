import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SystemHealth } from "./SystemHealth";

const { asked, perms } = vi.hoisted(() => ({ asked: [] as string[], perms: { owner: false } }));

vi.mock("./systemHealth/KeptAnswersPanel", () => ({ KeptAnswersPanel: () => null }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ can: () => perms.owner }) }));
vi.mock("../hooks/useQuery", () => ({
  useQuery: (key: string, _fn: unknown, _deps?: unknown, opts?: { enabled?: boolean }) => {
    if (opts?.enabled !== false) asked.push(key);
    const live = key === "/api/admin/health/live";
    const data = live
      ? { ok: true, time: "", db: { ok: true, latency_ms: 5 }, kv: { bound: false, ok: true, latency_ms: 0 }, counts: {} }
      : null;
    return { data, loading: false, error: null, fetching: false, placeholder: false, reload: () => {} };
  },
}));
vi.mock("../components/Layout", () => ({ PageHeader: () => null }));
vi.mock("./systemHealth/JobsPanel", () => ({ JobsPanel: () => null }));
vi.mock("./systemHealth/QueuesPanel", () => ({ QueuesPanel: () => null }));
vi.mock("./systemHealth/GithubChecksPanel", () => ({ GithubChecksPanel: () => null }));
vi.mock("./systemHealth/ServicesPanel", () => ({ ServicesPanel: () => null }));
vi.mock("./systemHealth/DatabasePanel", () => ({ DatabasePanel: () => null }));
vi.mock("./systemHealth/LoginsPanel", () => ({ LoginsPanel: () => null }));
vi.mock("./systemHealth/HubReportLine", () => ({ HubReportLine: () => null }));
vi.mock("./systemHealth/PerformancePanel", () => ({ PerformancePanel: () => null }));

beforeEach(() => {
  asked.length = 0;
});

describe("System Health ledger card", () => {
  it("is not asked for, and not shown, for someone who is not the owner", () => {
    perms.owner = false;
    const { queryByText } = render(<SystemHealth />);
    expect(asked).not.toContain("/api/admin/health/ledger");
    expect(queryByText("Ledger integrity")).toBeNull();
  });

  it("is asked for and shown for the owner", () => {
    perms.owner = true;
    const { getByText } = render(<SystemHealth />);
    expect(asked).toContain("/api/admin/health/ledger");
    expect(getByText("Ledger integrity")).toBeTruthy();
  });
});
