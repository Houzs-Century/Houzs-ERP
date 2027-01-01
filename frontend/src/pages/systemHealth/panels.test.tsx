import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JobsPanel } from "./JobsPanel";
import { QueuesPanel } from "./QueuesPanel";
import { GithubChecksPanel } from "./GithubChecksPanel";

const { apiGet, apiPost, may, confirm, failed } = vi.hoisted(() => ({
  apiGet: vi.fn(), apiPost: vi.fn(), may: { all: false }, confirm: vi.fn(), failed: vi.fn(),
}));

vi.mock("../../api/client", () => ({ api: { get: apiGet, post: apiPost } }));
vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ can: () => may.all }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm }) }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn() }) }));
vi.mock("../../vendor/scm/lib/mutation-error", () => ({ writeFailedAs: () => failed }));
vi.mock("../../hooks/useQuery", async () => {
  const React = await import("react");
  return {
    useQuery: (_key: string, fn: () => Promise<unknown>) => {
      const [data, setData] = React.useState<unknown>(null);
      React.useEffect(() => {
        void fn().then(setData);
      }, []);
      return { data, loading: data === null, error: null, fetching: false, placeholder: false, reload: () => {} };
    },
  };
});

beforeEach(() => {
  for (const f of [apiGet, apiPost, confirm, failed]) f.mockReset();
  may.all = false;
});

describe("JobsPanel", () => {
  it("shows one row per job with its verdict pill", async () => {
    apiGet.mockResolvedValue({
      ok: true,
      data: [
        { job: "email-outbox", cadence_min: 5, last_start: "2026-10-05T09:58:00Z", last_status: "ok", last_error: null,
          duration_ms: 1200, runs_24h: 288, failures_24h: 0, verdict: "ok", reason: "" },
        { job: "sla", cadence_min: 1440, last_start: "2026-10-05T02:00:00Z", last_status: "error", last_error: "boom",
          duration_ms: 50, runs_24h: 1, failures_24h: 1, verdict: "critical", reason: "Last run failed" },
      ],
    });
    render(<JobsPanel />);
    expect(await screen.findByText("email-outbox")).toBeTruthy();
    expect(screen.getByText("Critical")).toBeTruthy();
    expect(screen.getByText("boom")).toBeTruthy();
    expect(screen.getByText("2 jobs · 1 need attention")).toBeTruthy();
  });

  it("says so when the endpoint reports a failure", async () => {
    apiGet.mockResolvedValue({ ok: false, error: "db down", data: [] });
    render(<JobsPanel />);
    expect(await screen.findByText("Could not load background jobs: db down.")).toBeTruthy();
  });
});

describe("QueuesPanel", () => {
  it("shows each queue, a per-queue read failure, and the failed slip scan count", async () => {
    apiGet.mockResolvedValue({
      ok: true,
      queues: [
        { name: "email_outbox", label: "Email outbox", ok: true, waiting: 3, failed: 0, refused: 0, oldest_waiting_min: 45,
          last_success_at: null, closable: true, verdict: "warning", reason: "Oldest waiting item is 45 min old" },
        { name: "scan_jobs", label: "Document scans (OCR)", ok: false, error: "timeout" },
      ],
      items: { ok: true, rows: [] },
      failed_slip_scans: { ok: true, count_7d: 2 },
    });
    render(<QueuesPanel />);
    expect(await screen.findByText("Email outbox")).toBeTruthy();
    expect(screen.getByText("Warning")).toBeTruthy();
    expect(screen.getByText("45 min")).toBeTruthy();
    expect(screen.getByText("Could not read: timeout")).toBeTruthy();
    expect(screen.getByText("Failed order-slip scans, 7 days: 2")).toBeTruthy();
    expect(screen.getByText("Not measured")).toBeTruthy();
  });

  const refusedList = {
    ok: true, read_at: "2027-01-01T02:00:00.000Z",
    queues: [
      { name: "hris_clock", label: "Clock records to Houzs HR", ok: true, waiting: 0, failed: 0, refused: 2, oldest_waiting_min: null,
        last_success_at: "2027-01-01T01:30:00.000Z", closable: true, verdict: "warning", reason: "2 refused" },
    ],
    items: { ok: true, rows: [{ queue: "hris_clock", what: "Staff ZZ0001, clock-in 2026-12-31 01:00 UTC", status: "refused", reason: "unknown staff number", at: null }] },
    failed_slip_scans: { ok: true, count_7d: 0 },
  };

  it("names each refused record with its reason, and gives no button to a reader who may not close them", async () => {
    apiGet.mockResolvedValue(refusedList);
    render(<QueuesPanel />);
    expect(await screen.findByText("Staff ZZ0001, clock-in 2026-12-31 01:00 UTC")).toBeTruthy();
    expect(screen.getByText(/unknown staff number/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mark as dealt with" })).toBeNull();
  });

  it("marks only what the list showed as dealt with, after a yes, and shows a refusal", async () => {
    may.all = true;
    apiGet.mockResolvedValue(refusedList);
    confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
    render(<QueuesPanel />);
    const button = await screen.findByRole("button", { name: "Mark as dealt with" });
    fireEvent.click(button);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(apiPost).not.toHaveBeenCalled();
    apiPost.mockRejectedValueOnce(new Error("no"));
    fireEvent.click(button);
    await waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
    expect(apiPost).toHaveBeenCalledWith("/api/admin/health/queues/hris_clock/close?through=2027-01-01T02%3A00%3A00.000Z");
  });
});

describe("GithubChecksPanel", () => {
  it("shows what was not read as not measured, and a night with no stored copy as critical", async () => {
    apiGet.mockResolvedValue({
      ok: true, read_at: null,
      data: [
        { file: "a", label: "Nightly copy of the database", last_run_at: "2026-12-31T19:10:00Z", last_good_at: null, measured: true, verdict: "critical", reason: "The last run stored no copy" },
        { file: "b", label: "2990 selling prices", last_run_at: null, last_good_at: null, measured: false, verdict: "warning", reason: "Not measured" },
      ],
    });
    render(<GithubChecksPanel />);
    expect(await screen.findByText("Critical")).toBeTruthy();
    expect(screen.getByText("The last run stored no copy")).toBeTruthy();
    expect(screen.getByText("Not measured")).toBeTruthy();
    expect(screen.queryByText("OK")).toBeNull();
  });
});
